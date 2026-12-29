import { z } from "zod"
import { ContentHash, Id, Text, Timestamp, type ValueOf } from "../primitives"
import { PullRequestUrl, PullRequestView } from "./intake"
import { ApiErrorCode, HttpMethod, operation } from "./operation"

// Reading material without taking it in. Owner: M2. The texts of `describe` are part of the OpenAPI document.
//
// To read is not to know. This stores nothing, asks no model and starts nothing: there is no Source, no Belief, no pull
// request that waits and no sync afterwards. Whoever wants the material as knowledge says so with `importPullRequest`,
// `addDocument` or `addDocumentVersion`, and those take it in from its origin and not from this answer.
//
// Every active member may read what is stored here, as `getSource`, `getDocumentVersion` and `getPullRequest` show it already.
// Only an Admin may read what is not: another pull request, for which GitHub is asked with the token of the server, and an
// upload. The reader inside of the server decides that, so a caller that needs no HTTP gets the same answers.
//
// So a reference to material says what was read, and it is no evidence. Only what was taken in can be cited.

const Count = z.int().nonnegative()

export const MaterialType = { PullRequest: "pull_request", Upload: "upload", Document: "document", Source: "source" } as const
export type MaterialType = ValueOf<typeof MaterialType>

// The text of one answer. More of it is cut at the end of a line.
export const MATERIAL_LIMIT = { bytes: 256 * 1024 } as const

const DocumentName = Text.max(200)
export const MaterialRequest = z
  .discriminatedUnion("type", [
    z.strictObject({ type: z.literal(MaterialType.PullRequest), url: PullRequestUrl }).describe("One pull request of GitHub in any state. If it was taken in, its capture is read, which every member may do. Otherwise GitHub is asked with the token of the server, and only for an Admin. The text and `headRevision` always belong together"),
    z
      .strictObject({ type: z.literal(MaterialType.Upload), name: DocumentName, format: z.enum(["markdown", "text"]).optional(), content: z.union([z.strictObject({ text: Text }), z.strictObject({ base64: z.base64() })]) })
      .describe("A text that the caller holds. It is checked like a document and not kept, so whoever needs it again sends it again. Only for an Admin"),
    z.strictObject({ type: z.literal(MaterialType.Document), document: DocumentName, version: z.int().positive().optional() }).describe("A team document, also a version that waits, failed or holds no Belief: `isTakenIn` tells. Without a version, the newest"),
    z.strictObject({ type: z.literal(MaterialType.Source), sourceId: Id }).describe("One capture that evidence cites"),
  ])
  .describe("What to read. Nothing else can be read: no other address, no file of the server and no query")
export type MaterialRequest = z.infer<typeof MaterialRequest>

export const PullRequestMaterial = z.strictObject({
  repository: Text,
  number: z.int().positive(),
  state: z.enum(["open", "closed", "merged"]),
  isDraft: z.boolean().nullable().describe("Null if it was read from the capture"),
  baseBranch: Text,
  headRevision: Text,
  mergedAt: Timestamp.nullable(),
  changedFiles: Count.nullable().describe("Null if it was read from the capture"),
  importRefusal: Text.nullable().describe("Why it cannot be taken in now. Null if it can, or if it was already. See `record`"),
  record: PullRequestView.nullable().describe("What is recorded about it here. Null if it was never found or imported"),
})
export type PullRequestMaterial = z.infer<typeof PullRequestMaterial>

export const Material = z.strictObject({
  type: z.enum(MaterialType),
  reference: Text.describe("Names this content, whoever reads it and whenever: `pull-request/<owner>/<name>/<number>@<head>`, `document/<name>/<version>`, `source/<id>`, `upload/<hash>`. The same content of the same origin has the same one"),
  title: Text,
  origin: z.strictObject({ location: Text, url: z.url().nullable(), version: Text.nullable() }).describe("Where it comes from. `version` is the head of a pull request or the version of a document"),
  isTakenIn: z.boolean().describe("Whether this content was admitted as a Source, so that evidence can cite it. False for everything that was only read, and also for a document version that waits, failed or holds no Belief"),
  sourceId: Id.nullable().describe("The Source, if it was taken in"),
  text: z.string(),
  contentHash: ContentHash.describe("Of the whole content, also if `text` is cut"),
  lines: Count.describe("Of the whole content"),
  bytes: Count.describe("Of the whole content"),
  shownLines: Count.describe("How many of the lines `text` holds, from the first on"),
  isComplete: z.boolean().describe("False if `text` was cut at the limit"),
  locators: z.literal("lines").describe("A place in it is named `L<first>-L<last>`, counted from 1, as evidence does"),
  coverage: Text.describe("What the content shows of its origin, in the words that a Source of it would carry"),
  limitations: z.array(Text).describe("What the reader misses. Empty if nothing"),
  readAt: Timestamp,
  pullRequest: PullRequestMaterial.nullable().describe("Only for a pull request"),
})
export type Material = z.infer<typeof Material>

export const MATERIAL_OPERATIONS = {
  readMaterial: operation({
    method: HttpMethod.Post,
    errors: [ApiErrorCode.Conflict, ApiErrorCode.NotFound, ApiErrorCode.Unsupported],
    path: "/api/integrations/materials/read",
    summary:
      "Reads one pull request, uploaded text, document version or capture without taking it in. It stores nothing, asks no model, follows no repository and publishes nothing. A member may read what is stored here. `forbidden` for a member who asks for a pull request that was not taken in, or for an upload. `invalid_input` for an address that names no pull request, `not_found` if there is none or the token may not see it, `unsupported` for what is no text, `unavailable` if GitHub does not answer or limits the rate, or if the pull request changed whenever it was read: ask again",
    body: MaterialRequest,
    response: Material,
  }),
}
