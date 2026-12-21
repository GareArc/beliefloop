import { z } from "zod"
import {
  type BeliefDraft,
  BeliefKind,
  BeliefState,
  Confidence,
  type ExecutionContext,
  type ModelGateway,
  type ModelMessage,
  ModelPurpose,
  OperationError,
  OperationErrorCode,
  parseLocator,
  type PreparedSource,
  Text,
} from "../../../contracts"

// Bounds of one extraction. A capture that needs more Beliefs than this is split by its Provider, not truncated here.
const MAX_BELIEFS = 12
const MAX_EVIDENCE = 4
const MAX_OUTPUT_TOKENS = 6_000

type ProvidedKind = typeof BeliefKind.Observed | typeof BeliefKind.Asserted

// What a Provider tells its Interpreter about one capture. `context` helps to read the capture and is never evidence.
export type Interpretation = {
  capture: PreparedSource
  kinds: readonly [ProvidedKind, ...ProvidedKind[]]
  guidance: string
  context?: string
}

const INSTRUCTIONS = `You turn one captured source into atomic Beliefs. A Belief is one claim about one subject, along one aspect, within an explicit scope.

Rules:
- Claim only what the shown lines establish. Do not judge whether the source is right, and do not relate it to anything outside it.
- One Belief per claim. Split a statement that covers several subjects, aspects or scopes into several Beliefs.
- Prefer claims about behavior, values, conditions, rules and intent. Leave out trivial syntax, such as whether a function is exported or asynchronous or which types its parameters have, unless the source is about nothing else.
- Keep negations, conditions and exceptions exactly as stated. A condition or exception belongs in the claim or the scope, never dropped.
- If the source does not mention something, make no claim about it. Never turn missing content into a claim that something does not exist, is absent elsewhere or is the same elsewhere.
- scope names the location and version from the metadata, says that the claim rests only on the captured coverage, and states what remains unknown.
- subject, aspect and claim are concrete and self-contained. The claim is a full sentence that names its subject instead of "this", "it" or "yes".
- kind: "observed" for what the captured content itself does or contains, such as the behavior of code or a value it sets. "asserted" for what a document or a person states, such as an intent, a rule or a description. Use only the kinds you are allowed.
- confidence: "high" when the lines state the claim directly, "medium" when it needs a small reading step, "low" when it is uncertain.
- evidence: the lines as "L<n>" or "L<start>-L<end>", and quote, an exact excerpt copied from those lines without the line number prefix.
- reason: one short sentence on how the cited lines support the claim.
- Return an empty list when the source makes no claim about its subject matter. A question, a greeting, a person's own uncertainty, or a wish to check or ask someone else is not a claim.
- Invent no names, identifiers or facts. Write in the language of the source.

Answer with JSON only.`

const Extraction = (kinds: Interpretation["kinds"]) =>
  z.strictObject({
    beliefs: z
      .array(
        z.strictObject({
          subject: Text,
          aspect: Text,
          claim: Text,
          scope: Text,
          kind: z.enum(kinds),
          confidence: z.enum(Confidence),
          evidence: z.array(z.strictObject({ lines: z.string(), quote: Text })).min(1).max(MAX_EVIDENCE),
          reason: Text,
        }),
      )
      .max(MAX_BELIEFS),
  })
type Extraction = z.infer<ReturnType<typeof Extraction>>

// Lines as M1 counts them: only a line feed ends a line, and nothing after the last line feed is not a line.
export function linesOf(text: string): string[] {
  const lines = text.split("\n")
  if (lines.at(-1) === "") lines.pop()
  return lines
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim()

// Each line of the quote must occur in the cited lines, in order. A quote across lines may leave out what starts a line,
// such as the "+" of a diff, but cannot add or reorder text.
function isQuoted(quote: string, cited: string[]): boolean {
  const text = normalize(cited.join("\n"))
  let from = 0
  for (const line of quote.split("\n").map(normalize).filter(Boolean)) {
    const at = text.indexOf(line, from)
    if (at === -1) return false
    from = at + line.length
  }
  return true
}

// Says what is wrong with each cited piece of evidence, judged against the original bytes.
export function findGroundingProblems(extraction: Extraction, lines: string[]): string[] {
  const problems: string[] = []
  for (const [index, { evidence }] of extraction.beliefs.entries()) {
    for (const { lines: locator, quote } of evidence) {
      const range = parseLocator(locator)
      const where = `Belief ${index + 1}, evidence ${locator}`
      if (!range) problems.push(`${where}: lines must be L<n> or L<start>-L<end>`)
      else if (range.end > lines.length) problems.push(`${where}: the source has only ${lines.length} lines`)
      else if (!isQuoted(quote, lines.slice(range.start - 1, range.end))) {
        problems.push(`${where}: the quote is not in those lines`)
      }
    }
  }
  return problems
}

function describe({ capture: { source, bytes }, guidance, context, kinds }: Interpretation): string {
  const numbered = linesOf(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    .map((line, index) => `L${index + 1}| ${line}`)
    .join("\n")
  return [
    "Metadata:",
    `location: ${source.origin.location}`,
    `version: ${source.origin.version ?? "not given"}`,
    `media type: ${source.media_type}`,
    `coverage: ${source.coverage}`,
    `allowed kinds: ${kinds.join(", ")}`,
    "",
    guidance,
    ...(context ? ["", `Context to read the source with. It is not evidence and must not be cited:\n${context}`] : []),
    "",
    "Source, one line per row, each prefixed with its line number:",
    numbered,
  ].join("\n")
}

// Low confidence enters as Open. Everything else is Held, so that later judgments can use it within its scope.
function toDraft(belief: Extraction["beliefs"][number], sourceId: string): BeliefDraft {
  const locators = [...new Set(belief.evidence.map(({ lines }) => lines))]
  return {
    subject: belief.subject,
    aspect: belief.aspect,
    claim: belief.claim,
    scope: belief.scope,
    kind: belief.kind,
    state: belief.confidence === Confidence.Low ? BeliefState.Open : BeliefState.Held,
    confidence: belief.confidence,
    basis: { source_refs: locators.map(locator => ({ source_id: sourceId, locator })), premise_refs: [], reason: belief.reason },
  }
}

const AGAIN = "Answer again, following the rules. Cite only lines that exist and quote them exactly."

const isRepairable = (error: unknown) => error instanceof OperationError && error.code === OperationErrorCode.MalformedOutput

// One schema-constrained call. An answer that the schema rejects, or that cites lines or text the capture does not
// have, gets one targeted repair. A refusal or a cut-off answer is never repaired.
export async function interpret(
  gateway: ModelGateway,
  interpretation: Interpretation,
  context: ExecutionContext,
): Promise<BeliefDraft[]> {
  const { capture } = interpretation
  if (!capture.source.media_type.startsWith("text/")) {
    throw new OperationError(OperationErrorCode.UnsupportedCapability, "Only text captures can be interpreted")
  }
  const lines = linesOf(new TextDecoder().decode(capture.bytes))
  if (lines.every(line => line.trim() === "")) return []

  const output = Extraction(interpretation.kinds)
  const request = { instructions: INSTRUCTIONS, tools: [], output, maxOutputTokens: MAX_OUTPUT_TOKENS }
  const question: ModelMessage = { role: "user", content: describe(interpretation) }
  const ask = async (messages: ModelMessage[], purpose: ModelPurpose) => {
    const result = await gateway.generate({ ...request, messages, purpose }, context)
    if (result.type !== "output") throw new OperationError(OperationErrorCode.MalformedOutput, "The model asked for a tool")
    return { extraction: result.output, problems: findGroundingProblems(result.output, lines) }
  }
  const toDrafts = (extraction: Extraction) => extraction.beliefs.map(belief => toDraft(belief, capture.source.id))

  let repair: ModelMessage[]
  try {
    const { extraction, problems } = await ask([question], ModelPurpose.Judgment)
    if (problems.length === 0) return toDrafts(extraction)
    repair = [
      { role: "assistant", content: JSON.stringify(extraction), toolCalls: [] },
      { role: "user", content: `That answer has these problems:\n- ${problems.join("\n- ")}\n\n${AGAIN}` },
    ]
  } catch (error) {
    if (!isRepairable(error)) throw error
    repair = [{ role: "user", content: `An earlier answer did not match the output schema. ${AGAIN}` }]
  }

  const repaired = await ask([question, ...repair], ModelPurpose.Repair)
  if (repaired.problems.length > 0) {
    throw new OperationError(
      OperationErrorCode.MalformedOutput,
      `The extraction cited ${repaired.problems.length} lines or quotes that the capture does not have`,
    )
  }
  return toDrafts(repaired.extraction)
}
