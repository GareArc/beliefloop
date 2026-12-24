import { type ContentHash, isLegacyState, type MutationBatch, MutationType, type PreparedSource } from "../../../contracts"

// `digest` is what the bytes are, and `source.content_hash` what the caller says they are.
export type ReceivedCapture = PreparedSource & { digest: ContentHash }
export type ReceivedRequest = { batch: MutationBatch; captures: ReceivedCapture[]; fingerprint: string }
type RecordedRequest = { requestFingerprint: string; states: string[] }

// Takes its own copy of the bytes before it first waits, because the caller may reuse the buffer.
export async function receive(batch: MutationBatch): Promise<ReceivedRequest> {
  const copies = (batch.sources ?? []).map(({ source, bytes }) => ({ source, bytes: new Uint8Array(bytes) }))
  const captures = await Promise.all(copies.map(async copy => ({ ...copy, digest: await sha256(copy.bytes) })))
  return { batch, captures, fingerprint: await fingerprintOf(batch, batch.mutations, captures) }
}

// Whether the operation that was recorded is this request. A request from before version 0.6 was recorded with the state
// words Open and Held. The caller now says Active, so what is compared then is this request in the recorded words.
export async function isRecorded({ batch, captures, fingerprint }: ReceivedRequest, recorded: RecordedRequest): Promise<boolean> {
  if (recorded.requestFingerprint === fingerprint) return true
  const { states } = recorded
  if (states.length !== batch.mutations.length || !states.some(isLegacyState)) return false
  const inRecordedWords = batch.mutations.map((mutation, index) =>
    mutation.type === MutationType.Create ? { ...mutation, draft: { ...mutation.draft, state: states[index] } } : mutation,
  )
  return recorded.requestFingerprint === (await fingerprintOf(batch, inRecordedWords, captures))
}

function fingerprintOf(batch: MutationBatch, mutations: unknown[], captures: ReceivedCapture[]): Promise<string> {
  const identity = { ...batch, mutations, sources: captures.map(({ source, digest }) => ({ source, digest })) }
  return sha256(new TextEncoder().encode(canonicalJson(identity)))
}

// The fingerprint is stored, so it must not depend on the order in which a schema or a caller lists the keys.
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, part: unknown) =>
    part !== null && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1)))
      : part,
  )
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<ContentHash> {
  return `sha256:${new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex()}`
}
