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
  type Source,
  Text,
} from "../../../contracts"
import { tracedCall } from "../trace"

// Bounds of one extraction of one whole capture. Nothing is split, clipped or summarized: an answer over a bound fails
// the schema, a cut-off answer fails as truncated, and an extraction that reaches MAX_BELIEFS is recorded as saturated.
export const MAX_BELIEFS = 200
export const MAX_EVIDENCE = 12
// The largest output that the default generation model accepts: the provider documents 384K output tokens and its API
// accepts max_tokens up to 393,216. A profile with a smaller limit is given a smaller value through IngestionPorts.
export const DEFAULT_MAX_OUTPUT_TOKENS = 393_216

type ProvidedKind = typeof BeliefKind.Observed | typeof BeliefKind.Asserted

// How a Provider reads one line of its capture. A line that is not citable, such as metadata the Provider wrote, may
// not be cited. A marker is a prefix that frames the line, such as the "+" of a diff, and a quote may leave it out.
// `separates` marks a line, such as a diff hunk header, after which the next lines are not contiguous with the ones before.
export type LineRule = { citable: boolean; marker?: string; separates?: boolean }

// What a Provider tells its Interpreter about one capture. `context` helps to read the capture and is never evidence.
export type Interpretation = {
  capture: PreparedSource
  kinds: readonly [ProvidedKind, ...ProvidedKind[]]
  guidance: string
  context?: string
  // One rule per line. Without it every line is citable, and a diff capture has the markers of its hunk lines.
  lines?: LineRule[]
  // Every Belief must cite at least one line in this range, such as the latest turn of a conversation.
  mustCite?: { start: number; end: number; what: string }
  // What a Belief that still fails the grounding check after the one repair costs. Unless this is set, it fails the
  // whole delivery. If it is set, only that Belief is omitted, and Trace names it with its reasons.
  omitUngrounded?: boolean
}

const INSTRUCTIONS = `You turn one captured source into atomic Beliefs that describe it faithfully. A Belief is one claim about one subject, along one aspect, within an explicit scope.

What to describe:
- Describe what the shown lines establish, completely and in enough detail that a reader who cannot see the source could check each claim against it.
- Do not decide whether a fact is important, whether it is relevant to anything else, whether it conflicts with anything, whether something depends on it, or whether it deserves investigation. Later steps decide that. Describe the facts of the source evenly.
- Capture independently verifiable facts of every kind the lines show: business behavior; implementation behavior, such as the calls made and the values passed; conditions, branches and exceptions; defaults and fallbacks, with the exact rule that applies them, such as an operator that falls back only when a value is null or undefined; data transformations; execution semantics, such as iteration over a collection, whether calls are awaited one after another or run concurrently, ordering and error handling; and the scope a statement applies to, including any negation or limit.
- One Belief per independently verifiable fact. Split a statement that covers several subjects, aspects, conditions or scopes into several Beliefs. Keep in each claim the context it needs to be read on its own: the enclosing function, file or section, the branch or condition it holds under, and the exact names and values.
- Keep negations, conditions and exceptions exactly as stated. A condition or exception belongs in the claim or the scope, never dropped.
- Claim only what the shown lines establish. Do not judge whether the source is right, do not guess why it was written or what its author intended unless the lines state it, and do not relate it to anything outside it.
- A capture can be partial. If the source does not mention something, make no claim about it. Never turn missing content into a claim that something does not exist, is absent elsewhere or is the same elsewhere.

How to write each Belief:
- subject, aspect and claim are concrete and self-contained. The claim is a full sentence that names its subject instead of "this", "it" or "yes".
- scope names the location and version from the metadata, says that the claim rests only on the captured coverage, and states what remains unknown.
- kind: "observed" for what the captured content itself does or contains, such as the behavior of code or a value it sets. "asserted" for what a document or a person states, such as an intent, a rule or a description. Use only the kinds you are allowed. If only "observed" is allowed, report what a comment or document in the source states as an observation of that text, such as "The docstring added by the change states that …", not as a fact about the system.
- confidence: "high" when the lines state the claim directly, "medium" when it needs a small reading step, "low" when it is uncertain.
- evidence: the lines as "L<n>" or "L<start>-L<end>", and quote, one contiguous excerpt copied exactly from those lines, without the line number prefix. Whitespace and line breaks may differ, and the marker that starts a line, such as the "+", "-" or " " of a diff line or the ">" of a conversation line, may be left out, but nothing between the first and the last quoted word may be skipped. Quote the words that carry the claim, including any negation, condition or exception. Cite separate passages as separate evidence entries. In a diff, a hunk header line ("@@ … @@") starts another passage, and a quote may follow the code as it read before the change (the " " and "-" lines) or after it (the " " and "+" lines).
- reason: one short sentence on how the cited lines support the claim.
- Return an empty list when the source makes no claim about its subject matter. A question, a greeting, a person's own uncertainty, or a wish to check or ask someone else is not a claim.
- Invent no names, identifiers or facts. Write in the language of the source.

Answer with JSON only.`

const Extracted = (kinds: Interpretation["kinds"]) =>
  z.strictObject({
    subject: Text,
    aspect: Text,
    claim: Text,
    scope: Text,
    kind: z.enum(kinds),
    confidence: z.enum(Confidence),
    evidence: z.array(z.strictObject({ lines: z.string(), quote: Text })).min(1).max(MAX_EVIDENCE),
    reason: Text,
  })
const Extraction = (kinds: Interpretation["kinds"]) => z.strictObject({ beliefs: z.array(Extracted(kinds)).max(MAX_BELIEFS) })
type Extraction = z.infer<ReturnType<typeof Extraction>>

// The answer to a repair of grounding problems: one entry per Belief that had a problem, by its number in the earlier
// answer. `replacement` is the corrected Belief, or null to withdraw a claim that the capture does not support.
const Corrections = (kinds: Interpretation["kinds"]) =>
  z.strictObject({
    corrections: z
      .array(z.strictObject({ belief: z.int().positive(), replacement: Extracted(kinds).nullable() }))
      .max(MAX_BELIEFS),
  })
type Corrections = z.infer<ReturnType<typeof Corrections>>

// Lines as M1 counts them: only a line feed ends a line, and nothing after the last line feed is not a line.
export function linesOf(text: string): string[] {
  const lines = text.split("\n")
  if (lines.at(-1) === "") lines.pop()
  return lines
}

const DIFF_MEDIA_TYPES: ReadonlySet<string> = new Set(["text/x-diff", "text/x-patch"])
const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/

// The lines of a unified diff, with the marker of each line inside a hunk. A hunk header gives the number of old and
// new lines that follow, so a removed line that starts with "--" is not mistaken for a file header. Nothing outside a
// hunk has a marker.
export function diffLineRules(lines: string[]): LineRule[] {
  let old = 0
  let added = 0
  return lines.map(line => {
    const header = HUNK.exec(line)
    if (header) {
      old = Number(header[1] ?? 1)
      added = Number(header[2] ?? 1)
      return { citable: true, separates: true }
    }
    const marker = line[0]
    if (old + added > 0 && (marker === " " || marker === "-" || marker === "+")) {
      if (marker !== "+") old -= 1
      if (marker !== "-") added -= 1
      return { citable: true, marker }
    }
    return { citable: true }
  })
}

// Each run of added and removed lines in a diff, as a locator. Null for a source that is no diff.
export function changedLines({ media_type }: Pick<Source, "media_type">, text: string): string[] | null {
  if (!DIFF_MEDIA_TYPES.has(media_type)) return null
  const lines = linesOf(text)
  const runs: { start: number; end: number }[] = []
  for (const [index, { marker }] of diffLineRules(lines).entries()) {
    if (marker !== "+" && marker !== "-") continue
    // The note that a file ends without a line break can stand between its old and its new last line.
    const before = lines[index - 1]?.startsWith("\\") ? index - 1 : index
    const last = runs.at(-1)
    if (last && last.end === before) last.end = index + 1
    else runs.push({ start: index + 1, end: index + 1 })
  }
  return runs.map(({ start, end }) => (start === end ? `L${start}` : `L${start}-L${end}`))
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim()

// True when the quote is one contiguous excerpt of the cited lines after whitespace normalization. A line break counts
// as whitespace. Each cited line may be read with or without its marker, and nothing else may be left out.
export function isQuoted(quote: string, cited: { text: string; marker?: string }[]): boolean {
  const wanted = normalize(quote)
  if (wanted === "") return false
  const variants = cited.map(({ text, marker }) => {
    const whole = normalize(text)
    return marker !== undefined && text.startsWith(marker) ? [...new Set([whole, normalize(text.slice(marker.length))])] : [whole]
  })
  // The rest of the quote, from `at`, starts at the beginning of line `index`.
  const continues = (index: number, at: number): boolean => {
    if (at === wanted.length) return true
    if (index === variants.length) return false
    const rest = wanted.slice(at)
    return variants[index]!.some(line => {
      if (line === "") return continues(index + 1, at)
      if (rest.length <= line.length) return line.startsWith(rest)
      return rest.startsWith(line) && rest[line.length] === " " && continues(index + 1, at + line.length + 1)
    })
  }
  return variants.some((lines, index) =>
    lines.some(line => {
      if (line.includes(wanted)) return true
      // The quote starts inside this line and runs on into the next ones.
      for (let from = 0; from < line.length; from += 1) {
        const head = line.slice(from)
        if (wanted.startsWith(head) && wanted[head.length] === " " && continues(index + 1, head.length + 1)) return true
      }
      return false
    }),
  )
}

// The cited lines as they read, and in a diff also as the code read before the change (without its added lines) and
// after it (without its removed lines). Each is a real contiguous text, so a quote may follow any one of them.
function isQuotedInSomeVersion(quote: string, cited: { text: string; marker?: string }[]): boolean {
  const markers = new Set(cited.map(({ marker }) => marker))
  const versions = [cited]
  if (markers.has("+") && markers.has("-")) {
    versions.push(cited.filter(({ marker }) => marker !== "+"), cited.filter(({ marker }) => marker !== "-"))
  }
  return versions.some(version => isQuoted(quote, version))
}

// Says what is wrong with each cited piece of evidence, judged against the original bytes and the Provider's rules.
export function findGroundingProblems(
  extraction: Extraction,
  lines: string[],
  rules: LineRule[] = lines.map(() => ({ citable: true })),
  mustCite?: Interpretation["mustCite"],
): string[] {
  return [...groundingProblemsByBelief(extraction.beliefs, lines, rules, mustCite).values()].flat()
}

// The problems of each Belief that has any, by its position in the first complete answer. A withdrawn one is null.
function groundingProblemsByBelief(
  beliefs: (Extraction["beliefs"][number] | null)[],
  lines: string[],
  rules: LineRule[] = lines.map(() => ({ citable: true })),
  mustCite?: Interpretation["mustCite"],
): Map<number, string[]> {
  const found = new Map<number, string[]>()
  for (const [index, belief] of beliefs.entries()) {
    if (!belief) continue
    const { evidence } = belief
    const problems: string[] = []
    let cites = false
    for (const { lines: locator, quote } of evidence) {
      const range = parseLocator(locator)
      const where = `Belief ${index + 1}, evidence ${locator}`
      if (!range) problems.push(`${where}: lines must be L<n> or L<start>-L<end>`)
      else if (range.end > lines.length) problems.push(`${where}: the source has only ${lines.length} lines`)
      else if (rules.slice(range.start - 1, range.end).some(rule => !rule.citable)) {
        problems.push(`${where}: the range includes lines that may not be cited, such as metadata`)
      } else if (!isQuotedInSomeVersion(quote, lines.slice(range.start - 1, range.end).map((text, at) => ({ text, marker: rules[range.start - 1 + at]?.marker })))) {
        const header = rules.slice(range.start, range.end).findIndex(rule => rule.separates)
        const hint =
          header < 0
            ? ""
            : `; L${range.start + 1 + header} starts another hunk, so the lines on either side of it are separate passages that need separate evidence entries`
        problems.push(`${where}: the quote is not one contiguous excerpt of those lines${hint}`)
      } else if (mustCite && range.start <= mustCite.end && range.end >= mustCite.start) cites = true
    }
    if (mustCite && !cites) {
      problems.push(`Belief ${index + 1}: it must cite ${mustCite.what}, L${mustCite.start}-L${mustCite.end}`)
    }
    if (problems.length > 0) found.set(index, problems)
  }
  return found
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

function toDraft(belief: Extraction["beliefs"][number], sourceId: string): BeliefDraft {
  const locators = [...new Set(belief.evidence.map(({ lines }) => lines))]
  return {
    subject: belief.subject,
    aspect: belief.aspect,
    claim: belief.claim,
    scope: belief.scope,
    kind: belief.kind,
    state: BeliefState.Active,
    confidence: belief.confidence,
    basis: { source_refs: locators.map(locator => ({ source_id: sourceId, locator })), premise_refs: [], reason: belief.reason },
  }
}

const AGAIN =
  "Answer again, following the rules. Cite only lines that exist and may be cited, and quote one contiguous excerpt of them exactly."

// The numbered lines around each problem's cited range, so that a repair can find the right lines and copy them exactly.
function excerptsFor(problems: string[], lines: string[]): string {
  const shown = new Set<number>()
  for (const problem of problems) {
    const range = /evidence (L\d+(?:-L\d+)?)/.exec(problem)?.[1]
    const parsed = range ? parseLocator(range) : null
    if (!parsed) continue
    for (let line = Math.max(1, parsed.start - 3); line <= Math.min(lines.length, parsed.end + 3); line += 1) shown.add(line)
  }
  const numbers = [...shown].sort((a, b) => a - b)
  return numbers.map((line, at) => `${at > 0 && numbers[at - 1] !== line - 1 ? "…\n" : ""}L${line}| ${lines[line - 1]}`).join("\n")
}

// The trace shows that an extraction stopped at its bound, so nobody reads its Beliefs as a complete description.
async function recordSaturation(context: ExecutionContext, extracted: number): Promise<void> {
  const warning = `The extraction reached its limit of ${MAX_BELIEFS} Beliefs. The capture may state more than was extracted, so these Beliefs are not a complete description of it.`
  await tracedCall(context.trace, "ingestion.extraction_limit", { limit: MAX_BELIEFS, extracted }, async () => ({ saturated: true, warning }))
}

// The trace says what became of every candidate, so that an admitted delivery does not read as a complete description.
// `candidate` is the Belief's number in the first complete answer, as the problems name it.
type Grounding = {
  // What the one repair call was for, if there was one. A repair of the schema replaces the whole answer.
  repair: "none" | "schema" | "grounding"
  candidates: number
  initiallyValid: number
  sentToRepair: number
  corrected: number
  withdrawn: number
  rejected: number
  accepted: number
  omitted: { candidate: number; outcome: "withdrawn" | "rejected"; reasons: string[] }[]
}

async function recordGrounding(context: ExecutionContext, grounding: Grounding): Promise<void> {
  const { candidates, accepted, omitted } = grounding
  const note =
    omitted.length === 0
      ? "Every candidate is grounded."
      : `${omitted.length} of ${candidates} candidates were omitted, so the ${accepted} accepted Beliefs are not a complete description of the capture. A redelivery of an admitted capture recovers the same commit and does not add them.`
  await tracedCall(context.trace, "ingestion.grounding", { candidates }, async () => ({ ...grounding, note }))
}

const isRepairable = (error: unknown) => error instanceof OperationError && error.code === OperationErrorCode.MalformedOutput

// One schema-constrained call. An answer that the schema rejects gets one call for a whole new answer. An answer that
// cites lines or text that the capture does not have gets one call that corrects or withdraws only the Beliefs with a
// problem, shown the numbered lines around them; the other Beliefs stay exactly as they were. A refusal or a cut-off
// answer is never repaired. A repair that is itself malformed, incomplete or cut off always fails the delivery. A Belief
// that is still not grounded after a complete repair fails it too, unless the Provider omits such Beliefs.
export async function interpret(
  gateway: ModelGateway,
  interpretation: Interpretation,
  context: ExecutionContext,
  maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS,
): Promise<BeliefDraft[]> {
  const { capture, kinds, mustCite, omitUngrounded = false } = interpretation
  if (!capture.source.media_type.startsWith("text/")) {
    throw new OperationError(OperationErrorCode.UnsupportedCapability, "Only text captures can be interpreted")
  }
  const lines = linesOf(new TextDecoder().decode(capture.bytes))
  if (lines.every(line => line.trim() === "")) return []

  const rules =
    interpretation.lines ?? (DIFF_MEDIA_TYPES.has(capture.source.media_type) ? diffLineRules(lines) : undefined)
  if (rules && rules.length !== lines.length) {
    throw new OperationError(OperationErrorCode.InvalidInput, "The Provider must give one rule per line of its capture")
  }
  const question: ModelMessage = { role: "user", content: describe(interpretation) }
  const ask = async <T>(output: z.ZodType<T>, messages: ModelMessage[], purpose: ModelPurpose): Promise<T> => {
    const request = { instructions: INSTRUCTIONS, tools: [], output, maxOutputTokens, messages, purpose }
    const result = await gateway.generate(request, context)
    if (result.type !== "output") throw new OperationError(OperationErrorCode.MalformedOutput, "The model asked for a tool")
    return result.output
  }
  type Candidate = Extraction["beliefs"][number] | null
  const problemsOf = (candidates: Candidate[]) => groundingProblemsByBelief(candidates, lines, rules, mustCite)

  // One complete answer that the schema accepts, or the delivery fails.
  let first: Candidate[]
  let repaired = false
  try {
    first = (await ask(Extraction(kinds), [question], ModelPurpose.Judgment)).beliefs
  } catch (error) {
    if (!isRepairable(error)) throw error
    const again: ModelMessage = { role: "user", content: `An earlier answer did not match the output schema. ${AGAIN}` }
    first = (await ask(Extraction(kinds), [question, again], ModelPurpose.Repair)).beliefs
    repaired = true
  }

  const found = problemsOf(first)
  let candidates = first
  if (found.size > 0 && !repaired) {
    const numbers = [...found.keys()].map(index => index + 1)
    const problems = [...found.values()].flat()
    const correct: ModelMessage = {
      role: "user",
      content: [
        `That answer has these problems:\n- ${problems.join("\n- ")}`,
        `The lines around them read:\n${excerptsFor(problems, lines)}`,
        `Correct only Beliefs ${numbers.join(", ")}. Answer with one entry per Belief, by its number: the corrected Belief as "replacement", or null if the source does not support it. The other Beliefs stay as they are. ${AGAIN}`,
      ].join("\n\n"),
    }
    const assistant: ModelMessage = { role: "assistant", content: JSON.stringify({ beliefs: first }), toolCalls: [] }
    const { corrections } = await ask(Corrections(kinds), [question, assistant, correct], ModelPurpose.Repair)
    const answered = corrections.map(({ belief }) => belief).sort((a, b) => a - b)
    if (JSON.stringify(answered) !== JSON.stringify(numbers)) {
      throw new OperationError(
        OperationErrorCode.MalformedOutput,
        `The repair answered Beliefs ${answered.join(", ") || "none"} instead of ${numbers.join(", ")}`,
      )
    }
    const replacements = new Map(corrections.map(({ belief, replacement }) => [belief - 1, replacement]))
    candidates = first.map((belief, index) => (replacements.has(index) ? replacements.get(index)! : belief))
  }

  const remaining = problemsOf(candidates)
  if (remaining.size > 0 && !omitUngrounded) {
    const problems = [...remaining.values()].flat()
    throw new OperationError(
      OperationErrorCode.MalformedOutput,
      `The extraction cited ${problems.length} lines or quotes that the capture does not have: ${problems.slice(0, 5).join("; ")}`,
    )
  }
  const accepted = candidates.filter((belief, index) => belief !== null && !remaining.has(index)) as NonNullable<Candidate>[]
  if (omitUngrounded) {
    const omitted = candidates.flatMap((belief, index): Grounding["omitted"] => {
      if (belief === null) return [{ candidate: index + 1, outcome: "withdrawn", reasons: found.get(index)! }]
      return remaining.has(index) ? [{ candidate: index + 1, outcome: "rejected", reasons: remaining.get(index)! }] : []
    })
    const withdrawn = omitted.filter(({ outcome }) => outcome === "withdrawn").length
    const sentToRepair = repaired ? 0 : found.size
    await recordGrounding(context, {
      repair: repaired ? "schema" : found.size > 0 ? "grounding" : "none",
      candidates: first.length,
      initiallyValid: first.length - found.size,
      sentToRepair,
      corrected: repaired ? 0 : sentToRepair - omitted.length,
      withdrawn,
      rejected: omitted.length - withdrawn,
      accepted: accepted.length,
      omitted,
    })
    // An empty answer is a legitimate empty result. An answer whose every claim was refused is a failed extraction.
    if (first.length > 0 && accepted.length === 0) {
      const reasons = omitted.flatMap(({ reasons }) => reasons).slice(0, 5)
      throw new OperationError(
        OperationErrorCode.MalformedOutput,
        `None of the ${first.length} extracted Beliefs is grounded in the capture: ${reasons.join("; ")}`,
      )
    }
    if (problemsOf(accepted).size > 0) throw new Error("An accepted Belief is not grounded")
  }
  if (first.length >= MAX_BELIEFS) await recordSaturation(context, first.length)
  return accepted.map(belief => toDraft(belief, capture.source.id))
}
