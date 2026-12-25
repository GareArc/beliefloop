import { z } from "zod"
import {
  ActorRef,
  beliefKey,
  BeliefKind,
  type CanonicalReader,
  HumanSignal,
  type Id,
  isExactText,
  type PreparedSource,
  ReadStatus,
  type Source,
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
    // One misquoted line must not cost every other fact of a large diff.
    omitUngrounded: true,
    guidance:
      'This is a pull request diff. Inside a hunk, lines that start with "+" are added by the change, "-" removed, and " " unchanged context. Describe what the change adds, removes and modifies, and what the changed code and text do after the change, scoped to this pull request and its head revision. Name the file of each claim. Say that a line was removed only when the diff shows it removed. The diff shows only what its coverage names; other code is unknown.',
  }),
}

export const humanTaskIdOf = (submissionId: Id): Id => `human-${submissionId}`

const actorKey = ({ kind, id }: ActorRef) => `${kind}/${id}`

// Conversation lines carry this marker, so that no line of a turn can pass for a line of metadata.
const TURN_MARKER = ">"

const HUMAN_ORIGIN = "human-signal/"

type HumanCapture = { text: string; lines: LineRule[]; contribution: { start: number; end: number } }

// The structured capture of one submission: metadata lines that the Provider writes, then each turn under a line
// that names its speaker and the Beliefs the speaker cited, with every line of the turn marked. Only the marked lines can be cited. A turn's text is
// copied as it is, whatever it looks like.
export function humanCapture(signal: HumanSignal): HumanCapture {
  const { submissionId, author, reviewId, target, turns } = signal
  const final = reviewId ? "the Final Resolution of the Review" : "the statement of this submission"
  const rows: { text: string; citable: boolean }[] = [
    `Submission: ${submissionId}`,
    `Author: ${actorKey(author)}`,
    ...(reviewId ? [`Review: ${reviewId}`] : []),
    ...(target ? [`Target: ${beliefKey(target)}`] : []),
    `Conversation: ${turns.length} ${turns.length === 1 ? "turn" : "turns"} in order. The final turn is ${final}.`,
  ].map(text => ({ text, citable: false }))
  let contribution = { start: 0, end: 0 }
  for (const [index, { speaker, text, references = [] }] of turns.entries()) {
    const last = index === turns.length - 1
    const citing = references.length > 0 ? `, citing ${references.map(beliefKey).join(" and ")}` : ""
    rows.push({ text: `Turn ${index + 1} of ${turns.length}, by ${actorKey(speaker)}${citing}${last ? `, ${final}` : ""}:`, citable: false })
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

// Whether a capture is one that `humanCapture` wrote.
export const isConversation = ({ origin }: Pick<Source, "origin">) => origin.location.startsWith(HUMAN_ORIGIN)

// The lines of the final turn in the whole text of such a capture, if other turns come before it. The author confirmed
// only these; the others are comments. Null if there is nothing but the final turn. No line of a turn can pass for the
// line that begins one, because each is marked.
export function confirmedLines(text: string): { start: number; end: number } | null {
  const rows = text.replace(/\n$/, "").split("\n")
  const heading = rows.findLastIndex(row => /^Turn (\d+) of \1, by /.test(row))
  return heading < 0 || rows[heading]!.startsWith("Turn 1 of 1,") ? null : { start: heading + 2, end: rows.length }
}

export const humanPlan = (reader: Pick<CanonicalReader, "get">): ProviderPlan<HumanSignal> => ({
  parse: input => HumanSignal.parse(input),
  operationOf: async ({ submissionId }) => humanTaskIdOf(submissionId),
  capture(signal, operationId, now) {
    const { turns, reviewId, submissionId, author } = signal
    return capture(operationId, humanCapture(signal).text, {
      media_type: "text/plain",
      captured_at: now.toISOString(),
      origin: { location: `${HUMAN_ORIGIN}${submissionId}` },
      coverage: `The complete conversation supplied with ${reviewId ? `the Final Resolution of Review ${reviewId}` : "the statement"} in submission ${submissionId}: ${turns.length} ${turns.length === 1 ? "turn" : "turns"} in order, the final one by ${actorKey(author)}.`,
    })
  },
  async interpretation(signal, trace) {
    const { target, author, submissionId, reviewId } = signal
    const { lines, contribution } = humanCapture(signal)
    const found = target ? (await tracedCall(trace, "read.get", target, () => reader.get(target))).result : null
    const context =
      found?.status === ReadStatus.Ok
        ? `The submission names ${beliefKey(target!)}: subject "${found.value.belief.subject}", aspect "${found.value.belief.aspect}", claim "${found.value.belief.claim}", scope "${found.value.belief.scope}". It cannot supply words that the conversation does not contain.`
        : undefined
    const who = actorKey(author)
    const final = reviewId
      ? `The final turn, by ${who}, is the Final Resolution of Review ${reviewId}: the answer that ${who} explicitly confirmed.`
      : `The final turn, by ${who}, is the statement of this submission.`
    return {
      kinds: [BeliefKind.Asserted],
      guidance: [
        `This is the conversation supplied with submission ${submissionId}. The lines before the first turn and the "Turn … by …" lines are metadata and may not be cited. Every line of a turn starts with "${TURN_MARKER}".`,
        final,
        `Record only what the final turn states or confirms. Each Belief records one concrete thing that ${who} states or confirms in the final turn, with a scope that says it was stated by ${who} in submission ${submissionId} and names exactly what it applies to.`,
        `Earlier turns are context: the question, opinions, proposals, disagreements and hypotheses of the Discussion are not claims of this submission, whoever made them and however many speakers made them. Record what an earlier turn says only when the final turn confirms it explicitly, and then cite both. When the final turn cannot be read on its own, such as a short "yes", "no" or "agreed", cite the earlier turn that it answers or confirms together with the final turn, and write the claim out in full. A final turn alone never supports a claim whose words only an earlier turn contains.`,
        `If the final turn is uncertain, ambiguous, only asks a question, or depends on words that the conversation does not contain, make no claim from it.`,
      ].join(" "),
      lines,
      mustCite: { ...contribution, what: `the final turn, by ${who}` },
      ...(context && { context }),
    }
  },
})
