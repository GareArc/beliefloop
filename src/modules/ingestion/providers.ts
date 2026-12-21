import { z } from "zod"
import {
  beliefKey,
  BeliefKind,
  type CanonicalReader,
  HumanSignal,
  type Id,
  isExactText,
  type PreparedSource,
  ReadStatus,
  Text,
  Timestamp,
  type TraceRecorder,
} from "../../../contracts"
import { tracedCall } from "../trace"
import { capture, identityOf, sha256 } from "./capture"
import type { Interpretation } from "./interpreter"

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
  async operationOf({ location, version = "", content }) {
    return `ingest-text-${await identityOf(location, version, await hashOf(content))}`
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
  async operationOf({ repository, number, headRevision, diff }) {
    return `ingest-pr-${await identityOf(repository, String(number), headRevision, await hashOf(diff))}`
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
      'This is a pull request diff. Lines that start with "+" are added by the change, "-" removed, and " " unchanged context. Describe what the changed code does after the change, scoped to this pull request and its head revision. The diff shows only the files it changes; other code is unknown.',
  }),
}

export const humanTaskIdOf = (submissionId: Id): Id => `human-${submissionId}`

// The structured capture of one signal: who said it, what it answers, and the statement exactly as given.
function humanCapture({ submissionId, author, reviewId, target, content }: HumanSignal): string {
  return [
    `Submission: ${submissionId}`,
    `Author: ${author.kind}/${author.id}`,
    ...(reviewId ? [`Review: ${reviewId}`] : []),
    ...(target ? [`Target: ${beliefKey(target)}`] : []),
    "Statement:",
    content,
  ].join("\n")
}

export const humanPlan = (reader: Pick<CanonicalReader, "get">): ProviderPlan<HumanSignal> => ({
  parse: signal => HumanSignal.parse(signal),
  operationOf: async ({ submissionId }) => humanTaskIdOf(submissionId),
  capture: (signal, operationId, now) =>
    capture(operationId, humanCapture(signal), {
      media_type: "text/plain",
      captured_at: now.toISOString(),
      origin: { location: `human-signal/${signal.submissionId}` },
      coverage: `The complete ${signal.reviewId ? "answer" : "statement"} of ${signal.author.kind}/${signal.author.id} in submission ${signal.submissionId}.`,
    }),
  async interpretation({ target, author }, trace) {
    const found = target ? (await tracedCall(trace, "read.get", target, () => reader.get(target))).result : null
    const context =
      found?.status === ReadStatus.Ok
        ? `The person refers to ${beliefKey(target!)}: subject "${found.value.belief.subject}", aspect "${found.value.belief.aspect}", claim "${found.value.belief.claim}", scope "${found.value.belief.scope}".`
        : undefined
    return {
      kinds: [BeliefKind.Asserted],
      guidance: `This is what a person (${author.kind}/${author.id}) submitted. The lines before "Statement:" are metadata. Each Belief records one concrete thing the person states, cited from the statement lines, with a scope that says it was stated by this person in this submission and names exactly what it applies to.`,
      ...(context && { context }),
    }
  },
})
