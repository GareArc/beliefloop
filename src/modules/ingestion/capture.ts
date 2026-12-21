import { type ContentHash, type Id, type PreparedSource, type Source } from "../../../contracts"

const encoder = new TextEncoder()

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<ContentHash> {
  return `sha256:${new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex()}`
}

// A short stable name for the parts that make one delivery the same delivery. A changed part gives another name.
export async function identityOf(...parts: string[]): Promise<string> {
  const digest = await sha256(encoder.encode(parts.join("\u0000")))
  return digest.slice("sha256:".length, "sha256:".length + 24)
}

// One delivery captures one snapshot, so the capture is named after the operation. A retry or a redelivery of the same
// signal names the same capture, and a changed upstream gives another operation and therefore another capture.
export const sourceIdOf = (operationId: Id): Id => `source-${operationId}`

export type CaptureInput = Omit<Source, "id" | "content_hash">

export async function capture(operationId: Id, text: string, metadata: CaptureInput): Promise<PreparedSource> {
  const bytes = encoder.encode(text)
  const source: Source = { id: sourceIdOf(operationId), content_hash: await sha256(bytes), ...metadata }
  return { source, bytes }
}
