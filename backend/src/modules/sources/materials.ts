import { type CanonicalReader, type ContentHash, type Id, OperationError, OperationErrorCode, ReadStatus, type SourceRead } from "@beliefloop/contracts"
import { isConversation, linesOf, sha256, sourceIdOf } from "../ingestion"
import { type DocumentInput, previewDocument } from "./documents"
import { AccessRefused, type CollectedPullRequest, COLLECTED_BRANCH, DeliveryState, type Document, type GitHubReader, type RemotePullRequest, type VersionKey } from "./ports"
import { coverageOf, importRefusal } from "./pull-request"

// Reading what somebody points at without taking it in. It uses the same access, checks and locators as the collection, and
// it has no way to write: its ports only read. What is read here is no Source, and nothing remembers that it was read.

export type PullRequestKey = { repository: string; number: number }
export type MaterialRequest =
  | ({ type: "pull_request" } & PullRequestKey)
  // The caller holds it and gives it again for every reading.
  | ({ type: "upload" } & DocumentInput)
  // Without a version, the newest.
  | { type: "document"; document: string; version?: number }
  // One capture that evidence cites.
  | { type: "source"; sourceId: Id }

export type Material = {
  type: MaterialRequest["type"]
  // The same content of the same origin has the same one, whoever reads it. It is no evidence.
  reference: string
  title: string
  origin: { location: string; version: string | null }
  // The Source, if exactly this content was admitted. Only then can evidence cite it.
  sourceId: Id | null
  text: string
  // Of the whole content, also if `text` is cut.
  contentHash: ContentHash
  lines: number
  bytes: number
  shownLines: number
  isComplete: boolean
  coverage: string
  // What the reader misses.
  limitations: string[]
  pullRequest: PullRequestFacts | null
}
export type PullRequestFacts = Pick<RemotePullRequest, "repository" | "number" | "state" | "baseBranch" | "headRevision" | "mergedAt"> & {
  // Null if it was read from the capture, which does not hold them.
  isDraft: boolean | null
  changedFiles: number | null
  // Why it cannot be taken in, by its own state. Null if it can.
  refusal: string | null
}

export type MaterialPorts = {
  github: Pick<GitHubReader, "describePullRequest" | "readPullRequest">
  canonical: Pick<CanonicalReader, "readSource">
  // Null if it is not known here.
  pullRequest(key: PullRequestKey): Promise<CollectedPullRequest | null>
  document(name: string): Promise<Document | null>
  versionText(key: VersionKey): Promise<string>
}
export type MaterialOptions = {
  maxBytes: number
  // Whether more can be read than what is stored here: another pull request, for which GitHub is asked with the token of the
  // server, which can see more than what is shared here, and an upload. The caller decides by who asks.
  mayReadNew: boolean
  signal: AbortSignal
}

const encoder = new TextEncoder()
const hashOf = (text: string) => sha256(encoder.encode(text))
const missing = (message: string) => new NoMaterial(message)

// There is nothing to read under this name.
export class NoMaterial extends OperationError {
  override name = "NoMaterial"

  constructor(message: string) {
    super(OperationErrorCode.InvalidInput, message)
  }
}

// The first lines that fit, and always whole ones. A first line that is longer than the limit is left out.
function cut(text: string, maxBytes: number) {
  const bytes = encoder.encode(text)
  const lines = linesOf(text).length
  if (bytes.length <= maxBytes) return { text, lines, bytes: bytes.length, shownLines: lines, isComplete: true }
  const end = bytes.lastIndexOf(0x0a, maxBytes - 1) + 1
  const shown = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, end))
  return { text: shown, lines, bytes: bytes.length, shownLines: shown === "" ? 0 : linesOf(shown).length, isComplete: false }
}

type Read = Pick<Material, "type" | "reference" | "title" | "origin" | "sourceId" | "coverage" | "contentHash"> & { content: string; omissions?: string[]; pullRequest?: PullRequestFacts }

export async function readMaterial(ports: MaterialPorts, request: MaterialRequest, { maxBytes, mayReadNew, signal }: MaterialOptions): Promise<Material> {
  function refuseNew(what: string) {
    if (!mayReadNew) throw new OperationError(OperationErrorCode.Forbidden, `Only an Admin may read ${what}`)
  }

  async function captured(sourceId: Id): Promise<{ source: SourceRead["source"]; content: string }> {
    const read = await ports.canonical.readSource({ source_id: sourceId })
    if (read.status !== ReadStatus.Ok) throw missing("There is no such source")
    const { source, bytes } = read.value
    if (!source.media_type.startsWith("text/")) throw new OperationError(OperationErrorCode.UnsupportedCapability, `A capture of type ${source.media_type} holds no text to read`)
    return { source, content: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) }
  }

  async function ofPullRequest(key: PullRequestKey): Promise<Read> {
    const known = await ports.pullRequest(key)
    const at = (repository: string, headRevision: string) => ({
      type: "pull_request" as const,
      reference: `pull-request/${repository}/${key.number}@${headRevision}`,
      origin: { location: `${repository}/pull/${key.number}`, version: headRevision },
    })
    // It is shared here already, and GitHub could say nothing new about a merged pull request.
    if (known?.processing.state === DeliveryState.Admitted) {
      const { repository, number, title, headRevision, mergedAt } = known
      const sourceId = sourceIdOf(known.processing.operationId!)
      const { source, content } = await captured(sourceId)
      const pullRequest = { repository, number, state: "merged" as const, isDraft: null, baseBranch: COLLECTED_BRANCH, headRevision, mergedAt, changedFiles: null, refusal: null }
      return { ...at(repository, headRevision), title, sourceId, content, contentHash: source.content_hash, coverage: source.coverage, pullRequest }
    }
    refuseNew("a pull request that was not taken in")
    const { diff, title, ...remote } = await fromGitHub(key.number, () => ports.github.readPullRequest(key.repository, key.number, signal))
    const { repository, number, state, isDraft, baseBranch, headRevision, mergedAt, changedFiles } = remote
    const pullRequest = { repository, number, state, isDraft, baseBranch, headRevision, mergedAt, changedFiles, refusal: importRefusal(remote) }
    return { ...at(repository, headRevision), title, sourceId: null, content: diff, contentHash: await hashOf(diff), coverage: coverageOf({ ...remote, diff }), pullRequest }
  }

  async function ofUpload(input: DocumentInput): Promise<Read> {
    refuseNew("an upload")
    const { name, text, contentHash, coverage, omissions } = await previewDocument(input)
    return { type: "upload", reference: `upload/${contentHash}`, title: name, origin: { location: name, version: null }, sourceId: null, content: text, contentHash, coverage, omissions }
  }

  async function ofDocument(name: string, wanted?: number): Promise<Read> {
    const document = await ports.document(name)
    const found = document?.versions.find(({ version }) => wanted === undefined || version === wanted)
    if (!found) throw missing("There is no such document version")
    const { version, contentHash, coverage, processing } = found
    const sourceId = processing.state === DeliveryState.Admitted ? sourceIdOf(processing.operationId!) : null
    const content = await ports.versionText({ document: name, version })
    return { type: "document", reference: `document/${encodeURIComponent(name)}/${version}`, title: name, origin: { location: name, version: String(version) }, sourceId, content, contentHash, coverage }
  }

  async function ofSource(sourceId: Id): Promise<Read> {
    const { source, content } = await captured(sourceId)
    const { location, version = null } = source.origin
    return { type: "source", reference: `source/${sourceId}`, title: isConversation(source) ? "A confirmed conclusion" : location, origin: { location, version }, sourceId, content, contentHash: source.content_hash, coverage: source.coverage }
  }

  async function read(): Promise<Read> {
    switch (request.type) {
      case "pull_request":
        return ofPullRequest(request)
      case "upload":
        return ofUpload(request)
      case "document":
        return ofDocument(request.document, request.version)
      case "source":
        return ofSource(request.sourceId)
    }
  }

  const { content, omissions = [], pullRequest = null, ...rest } = await read()
  const shown = cut(content, maxBytes)
  const isCut = shown.isComplete ? [] : [`Only the first ${shown.shownLines} of ${shown.lines} lines are shown.`]
  const isUnmerged = pullRequest && pullRequest.state !== "merged" ? ["It is not merged, so its content can still change."] : []
  return { ...rest, ...shown, limitations: [...omissions, ...isUnmerged, ...isCut], pullRequest }
}

// Without a repository of its own, a refusal is about this pull request.
export async function fromGitHub<T>(number: number, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask()
  } catch (error) {
    if (error instanceof AccessRefused && error.status === "not_found") throw missing(`GitHub does not know pull request ${number} of this repository, or the token may not see it`)
    throw error
  }
}

// The names and the number in the address of a pull request, as a browser shows it. Nothing ever opens this address, so no
// other host can be reached through it.
export function parsePullRequestUrl(text: string): PullRequestKey {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : null
  const isGitHub = url !== null && url.protocol === "https:" && (url.hostname === "github.com" || url.hostname === "www.github.com") && url.port === "" && url.username === "" && url.password === ""
  const [, owner, name, number] = (isGitHub && /^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d{0,8})(?:\/.*)?$/.exec(url.pathname)) || []
  if (!owner || !name) throw new OperationError(OperationErrorCode.InvalidInput, "This is no address of a pull request. It looks like https://github.com/<owner>/<name>/pull/<number>")
  return { repository: `${owner}/${name}`.toLowerCase(), number: Number(number) }
}
