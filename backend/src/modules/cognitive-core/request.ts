import type { ContentHash, MutationBatch, PreparedSource } from "@beliefloop/contracts"

// `digest` is what the bytes are, and `source.content_hash` what the caller says they are.
export type ReceivedCapture = PreparedSource & { digest: ContentHash }
export type ReceivedRequest = { batch: MutationBatch; captures: ReceivedCapture[]; fingerprint: string }

// Takes its own copy of the bytes before it first waits, because the caller may reuse the buffer.
export async function receive(batch: MutationBatch): Promise<ReceivedRequest> {
  const copies = (batch.sources ?? []).map(({ source, bytes }) => ({ source, bytes: new Uint8Array(bytes) }))
  const captures = await Promise.all(copies.map(async copy => ({ ...copy, digest: await sha256(copy.bytes) })))
  return { batch, captures, fingerprint: await fingerprintOf(batch, captures) }
}

function fingerprintOf(batch: MutationBatch, captures: ReceivedCapture[]): Promise<string> {
  const identity = { ...batch, sources: captures.map(({ source, digest }) => ({ source, digest })) }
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
