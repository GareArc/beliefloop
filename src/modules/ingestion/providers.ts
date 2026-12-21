import { z } from "zod"
import {
  ActorRef,
  beliefKey,
  BeliefKind,
  type CanonicalReader,
  HumanSignal,
  type Id,
  isExactText,
  OperationError,
  OperationErrorCode,
  type PreparedSource,
  ReadStatus,
  Text,
  Timestamp,
  type TraceRecorder,
} from "../../../contracts"
import { tracedCall } from "../trace"
import { capture, identityOf, sha256 } from "./capture"
import type { Interpretation, LineRule } from "./interpreter"

// Content is captured exactly as given. It may be empty: an empty capture yields no Belief.
const Content = z.string().refine(isExactText, "must not contain NUL or an unpaired surrogate")

// Background or initial context that a person supplied, such as a design document or a code file.
export const TextSignal = z.strictObject({
  location: Text,
  version: Text.optional(),
  mediaType: z.string().regex(/^text\/[\w.+-]+$/, "must be a text media type").default("text/plain"),
  coverage: Text,
  content: Content,
  capturedAt: Timestamp.optional(),
})
export type TextSignal = z.input<typeof TextSignal>

// An authorized, sanitized snapshot of one pull request diff at one head revision.
export const PullRequestSignal = z.strictObject({
  repository: Text,
  number: z.int().positive(),
  headRevision: Text,
  coverage: Text,
  diff: Content,
  capturedAt: Timestamp.optional(),
})
export type PullRequestSignal = z.input<typeof PullRequestSignal>

// How a Provider turns its signal into one capture and asks its Interpreter about it.
export type ProviderPlan<S> = {
  parse(signal: unknown): S
  // The operation ID of a delivery. The same signal gives the same ID, so a redelivery cannot commit twice.
  operationOf(signal: S): Promise<Id>
  capture(signal: S, operationId: Id, now: Date): Promise<PreparedSource>
  // Reads that help to interpret are recorded in the run's trace.
  interpretation(signal: S, trace: TraceRecorder): Promise<Omit<Interpretation, "capture">>
}

const encoder = new TextEncoder()
const hashOf = (text: string) => sha256(encoder.encode(text))

export const textPlan: ProviderPlan<z.output<typeof TextSignal>> = {
  parse: signal => TextSignal.parse(signal),
  // Everything that the capture records except when it was taken: a replay at another time is the same snapshot, and
  // the same bytes under another coverage or media type are another one.
  async operationOf({ location, version = "", mediaType, coverage, content }) {
    return `ingest-text-${await identityOf(location, version, mediaType, coverage, await hashOf(content))}`
  },
  capture: (signal, operationId, now) =>
    capture(operationId, signal.content, {
      media_type: signal.mediaType,
      captured_at: signal.capturedAt ?? now.toISOString(),
      origin: { location: signal.location, ...(signal.version && { version: signal.version }) },
      coverage: signal.coverage,
    }),
  interpretation: async () => ({
    kinds: [BeliefKind.Observed, BeliefKind.Asserted],
    guidance:
      "This is background material that a person supplied. Code and data are observed. What a document states, such as a description, an intent or a rule, is asserted.",
  }),
}

export const pullRequestPlan: ProviderPlan<z.output<typeof PullRequestSignal>> = {
  parse: signal => PullRequestSignal.parse(signal),
  async operationOf({ repository, number, headRevision, coverage, diff }) {
    return `ingest-pr-${await identityOf(repository, String(number), headRevision, coverage, await hashOf(diff))}`
  },
  capture: (signal, operationId, now) =>
    capture(operationId, signal.diff, {
      media_type: "text/x-diff",
      captured_at: signal.capturedAt ?? now.toISOString(),
      origin: { location: `${signal.repository}/pull/${signal.number}`, version: signal.headRevision },
      coverage: signal.coverage,
    }),
  interpretation: async () => ({
    kinds: [BeliefKind.Observed],
    guidance:
      'This is a pull request diff. Inside a hunk, lines that start with "+" are added by the change, "-" removed, and " " unchanged context. Describe what the change adds, removes and modifies, and what the changed code and text do after the change, scoped to this pull request and its head revision. Name the file of each claim. Say that a line was removed only when the diff shows it removed. The diff shows only what its coverage names; other code is unknown.',
  }),
}

export const humanTaskIdOf = (submissionId: Id): Id => `human-${submissionId}`

// The conversation that a person's submission carries, in order. M6 supplies it in `HumanSignal.content` as a JSON
// transcript in this format. Plain text is a conversation of one turn: a standalone statement by the author.
export const TRANSCRIPT_FORMAT = "beliefloop.transcript/v1"

export const Transcript = z.strictObject({
  format: z.literal(TRANSCRIPT_FORMAT),
  // Every turn supplied with the submission, earliest first. The last turn is the contribution of this submission.
  turns: z.array(z.strictObject({ speaker: ActorRef, text: Text })).min(1),
})
export type Transcript = z.infer<typeof Transcript>
type Turn = Transcript["turns"][number]

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)
const actorKey = ({ kind, id }: ActorRef) => `${kind}/${id}`

// The turns of a submission. Content that is a JSON object with a `format` field must be a valid transcript; any
// other content is the statement of the author. An Answer must carry the question it answers, so it needs a turn
// before the reply. The last turn must be the author's.
export function conversationOf({ content, author, reviewId }: HumanSignal): Turn[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    parsed = undefined
  }
  const isTranscript = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && "format" in parsed
  let turns: Turn[]
  if (isTranscript) {
    const transcript = Transcript.safeParse(parsed)
    if (!transcript.success) throw invalid(`The transcript is not valid: ${z.prettifyError(transcript.error)}`)
    turns = transcript.data.turns
  } else {
    turns = [{ speaker: author, text: content }]
  }
  if (actorKey(turns.at(-1)!.speaker) !== actorKey(author)) {
    throw invalid("The last turn of the transcript must be the author's contribution")
  }
  if (reviewId !== undefined && turns.length < 2) {
    throw invalid("An Answer must carry the conversation with the question it answers, not the reply alone")
  }
  return turns
}

// Conversation lines carry this marker, so that no line of a turn can pass for a line of metadata.
const TURN_MARKER = ">"

type HumanCapture = { text: string; lines: LineRule[]; contribution: { start: number; end: number } }

// The structured capture of one submission: metadata lines that the Provider writes, then each turn under a line
// that names its speaker, with every line of the turn marked. Only the marked lines can be cited.
export function humanCapture(signal: HumanSignal, turns: Turn[]): HumanCapture {
  const { submissionId, author, reviewId, target } = signal
  const rows: { text: string; citable: boolean }[] = [
    `Submission: ${submissionId}`,
    `Author: ${actorKey(author)}`,
    ...(reviewId ? [`Review: ${reviewId}`] : []),
    ...(target ? [`Target: ${beliefKey(target)}`] : []),
    `Conversation: ${turns.length} ${turns.length === 1 ? "turn" : "turns"} in order. The last turn is the contribution of this submission.`,
  ].map(text => ({ text, citable: false }))
  let contribution = { start: 0, end: 0 }
  for (const [index, { speaker, text }] of turns.entries()) {
    const last = index === turns.length - 1
    rows.push({ text: `Turn ${index + 1} of ${turns.length}, by ${actorKey(speaker)}${last ? ", this submission" : ""}:`, citable: false })
    const start = rows.length + 1
    for (const line of text.split("\n")) rows.push({ text: line === "" ? TURN_MARKER : `${TURN_MARKER} ${line}`, citable: true })
    if (last) contribution = { start, end: rows.length }
  }
  return {
    text: `${rows.map(({ text }) => text).join("\n")}\n`,
    lines: rows.map(({ citable }) => (citable ? { citable, marker: TURN_MARKER } : { citable })),
    contribution,
  }
}

export const humanPlan = (reader: Pick<CanonicalReader, "get">): ProviderPlan<HumanSignal> => ({
  parse(input) {
    const signal = HumanSignal.parse(input)
    conversationOf(signal)
    return signal
  },
  operationOf: async ({ submissionId }) => humanTaskIdOf(submissionId),
  capture(signal, operationId, now) {
    const turns = conversationOf(signal)
    return capture(operationId, humanCapture(signal, turns).text, {
      media_type: "text/plain",
      captured_at: now.toISOString(),
      origin: { location: `human-signal/${signal.submissionId}` },
      coverage: `The complete conversation supplied with ${signal.reviewId ? `the answer to Review ${signal.reviewId}` : "the statement"} in submission ${signal.submissionId}: ${turns.length} ${turns.length === 1 ? "turn" : "turns"} in order, the last by ${actorKey(signal.author)}.`,
    })
  },
  async interpretation(signal, trace) {
    const { target, author, submissionId } = signal
    const turns = conversationOf(signal)
    const { lines, contribution } = humanCapture(signal, turns)
    const found = target ? (await tracedCall(trace, "read.get", target, () => reader.get(target))).result : null
    const context =
      found?.status === ReadStatus.Ok
        ? `The submission names ${beliefKey(target!)}: subject "${found.value.belief.subject}", aspect "${found.value.belief.aspect}", claim "${found.value.belief.claim}", scope "${found.value.belief.scope}". It cannot supply words that the conversation does not contain.`
        : undefined
    const who = actorKey(author)
    return {
      kinds: [BeliefKind.Asserted],
      guidance: [
        `This is the conversation supplied with submission ${submissionId}. The lines before the first turn and the "Turn … by …" lines are metadata and may not be cited. Every line of a turn starts with "${TURN_MARKER}".`,
        `Record only what the last turn, by ${who}, states. Each Belief records one concrete thing that ${who} states in that turn, with a scope that says it was stated by ${who} in submission ${submissionId} and names exactly what it applies to.`,
        `Earlier turns are context. Cite them as well when the last turn cannot be read without them, such as the question that a short reply like "yes" or "no" answers, and then write the claim out in full. Do not attribute to ${who} what another speaker said, unless ${who} states it, for example by agreeing explicitly. Several speakers saying something is not agreement of anyone else.`,
        `If the last turn is uncertain, ambiguous or depends on words that the conversation does not contain, make no claim from it.`,
      ].join(" "),
      lines,
      mustCite: { ...contribution, what: `the last turn, by ${who}` },
      ...(context && { context }),
    }
  },
})
