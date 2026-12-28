import { type ContentHash, isExactText, OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { linesOf, MAX_BELIEFS, sha256 } from "../ingestion"
import { type DocumentContent, DocumentFormat } from "./ports"

// Everything that document intake supports. Any other format is refused, never converted.
export const SUPPORTED_DOCUMENTS = {
  formats: [
    { format: DocumentFormat.Markdown, mediaType: "text/markdown", extensions: [".md", ".markdown"] },
    { format: DocumentFormat.Text, mediaType: "text/plain", extensions: [".txt"] },
  ],
  encoding: "UTF-8",
  // Leaves room for line numbers and a repair in the one request that the Provider may send.
  maxBytes: 256 * 1024,
  // One version is read in one extraction, which stops at this number.
  maxBeliefsPerVersion: MAX_BELIEFS,
  // Evidence names lines of the captured text. Headings are text like any other line.
  locators: "lines",
} as const

const MAX_NAME_LENGTH = 200

export type DocumentInput = {
  // Identifies the document, such as `upload-rules.md`.
  name: string
  // Pasted text, or the bytes of an uploaded file.
  content: string | Uint8Array
  // Needed for an upload whose name does not tell. Pasted text is plain unless its name or this says otherwise.
  format?: DocumentFormat
}

// Exactly what would be captured.
export type DocumentPreview = DocumentContent & { name: string; omissions: string[] }

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)
const unsupported = (message: string) => new OperationError(OperationErrorCode.UnsupportedCapability, message)

function checkName(name: string): string {
  // A URL has no segment with one of these two names.
  if (name === "." || name === "..") throw invalid("A document cannot be named . or ..")
  if (name.trim() !== name || name === "" || name.length > MAX_NAME_LENGTH || /\p{Cc}/u.test(name) || !isExactText(name)) {
    throw invalid(`A document needs a name of one line, with up to ${MAX_NAME_LENGTH} characters and no space around it`)
  }
  return name
}

function formatOf({ name, content, format }: DocumentInput) {
  const { formats } = SUPPORTED_DOCUMENTS
  const extension = /\.[^./\\]+$/.exec(name)?.[0].toLowerCase()
  const found = format
    ? formats.find(known => known.format === format)
    : (formats.find(({ extensions }) => (extensions as readonly string[]).includes(extension ?? "")) ??
      (typeof content === "string" ? formats.find(known => known.format === DocumentFormat.Text) : undefined))
  if (found) return found
  throw unsupported(`Only these files can be read: ${formats.flatMap(({ extensions }) => extensions).join(", ")}`)
}

function decode(content: string | Uint8Array): string {
  if (typeof content === "string") return content
  try {
    // A byte order mark stays, so that the text holds every byte of the file.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content)
  } catch {
    throw unsupported("The file is not UTF-8 text")
  }
}

const countOf = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

// What a reader of the rendered document would have and the captured text does not.
function omissionsOf(format: DocumentFormat, text: string): string[] {
  if (format !== DocumentFormat.Markdown) return []
  const images = countOf(text, /!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])|<img\b/gi)
  const links = countOf(text, /(?<!!)\[[^\]]+\](?:\([^)]*\)|\[[^\]]*\])|<a\b[^>]*\bhref\b|<https?:/gi)
  return [
    ...(images > 0 ? [`Images were not opened (${images} referenced).`] : []),
    ...(links > 0 ? [`Linked pages were not read (${links} referenced).`] : []),
  ]
}

// Checks a document and shows what a version of it would capture. It writes nothing and asks no model.
export async function previewDocument(input: DocumentInput): Promise<DocumentPreview> {
  const name = checkName(input.name)
  const { format, mediaType } = formatOf(input)
  const { maxBytes } = SUPPORTED_DOCUMENTS
  const tooLarge = (bytes: number) => invalid(`The document has ${bytes} bytes. The limit is ${maxBytes}.`)
  if (typeof input.content !== "string" && input.content.length > maxBytes) throw tooLarge(input.content.length)
  const text = decode(input.content)
  if (!isExactText(text)) throw unsupported("The document holds characters that are not text")
  if (text.trim() === "") throw invalid("The document holds no text")
  const encoded = new TextEncoder().encode(text)
  if (encoded.length > maxBytes) throw tooLarge(encoded.length)
  const omissions = omissionsOf(format, text)
  const contentHash: ContentHash = await sha256(encoded)
  return {
    name,
    format,
    mediaType,
    text,
    contentHash,
    lines: linesOf(text).length,
    bytes: encoded.length,
    omissions,
    coverage: ["The whole text of the document.", ...omissions].join(" "),
  }
}
