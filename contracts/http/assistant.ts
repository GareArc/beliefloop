import { z } from "zod"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { EvidenceLink } from "./entity"
import { AnswerKind, ApiErrorCode, ApiFailure, HttpMethod, operation, pageOf, pageQuery, StreamFailed } from "./operation"

// Guidance for one member, and an assistant that answers questions about what the workspace knows. See #103. The texts of
// `describe` are part of the OpenAPI document.
//
// What exists already: the progress of the shared setup is `getSetup`, and the personal welcome is `getOnboarding`. The
// next steps are read from both and store nothing. The welcome stays optional and independent: no step here has to be done,
// none blocks an operation, and nothing that a member does here completes the shared setup.
//
// The assistant only reads
// - It creates no Ticket, writes no comment, resolves nothing and changes no Belief, and it offers no operation that does.
// - A conversation is no source. It is never admitted, searched, read by another role or used as evidence. A document gets
//   in through `addDocument` and an answer through the resolution of a Ticket, each by the explicit act of a person.
// - It reads what the member may read. Private reviews of questions are not among it, also not for an Admin.
// - What it says is no Belief and can be wrong. `citations` name what it rests on.
// - A conversation belongs to the member who started it. For anybody else, also an Admin, it does not exist: `not_found`.

export const NextStepCode = {
  AcknowledgeWelcome: "acknowledge_welcome",
  CompleteProfile: "complete_profile",
  PrepareDocument: "prepare_document",
  AddDocument: "add_document",
  MarkGuidance: "mark_guidance",
  AddRepository: "add_repository",
  EnableRepository: "enable_repository",
  CheckRepository: "check_repository",
  CollectEarlierPullRequests: "collect_earlier_pull_requests",
  RetryDocuments: "retry_documents",
  RetryPullRequests: "retry_pull_requests",
  CompleteSetup: "complete_setup",
  ReadPriorityFindings: "read_priority_findings",
  ExploreBeliefs: "explore_beliefs",
} as const
export type NextStepCode = ValueOf<typeof NextStepCode>

export const STEP_OPERATIONS = [
  "acknowledgeOnboarding",
  "updateProfile",
  "getDocumentGuide",
  "addDocument",
  "setDocument",
  "addRepository",
  "setRepository",
  "checkRepository",
  "backfillRepository",
  "retryDocumentVersion",
  "retryPullRequest",
  "completeSetup",
  "listFindings",
  "listBeliefs",
] as const
export type StepOperation = (typeof STEP_OPERATIONS)[number]

export const NextStep = z.strictObject({
  code: z.enum(NextStepCode).describe("What helps, as a code to translate"),
  scope: z.enum(["personal", "shared"]).describe("`personal`: it concerns this member alone. `shared`: it belongs to the setup of the workspace and is done for everybody"),
  target: z
    .strictObject({
      operation: z.enum(STEP_OPERATIONS),
      query: z.record(z.string(), Text).describe("The query as it stands in the URL. Empty for most"),
    })
    .describe("The operation of this API that does it or shows it. The caller may call it. Whatever else it needs, such as a name or a file, the member has to say"),
  count: z.int().positive().nullable().describe("How many records wait for it, where that is known"),
})
export type NextStep = z.infer<typeof NextStep>

export const DocumentGuide = z.strictObject({
  limits: z.strictObject({
    extensions: z.array(Text),
    encoding: Text,
    maxBytes: z.int().positive(),
    maxBeliefsPerVersion: z.int().positive().describe("A longer document is better split by subject"),
  }),
  advice: z.array(z.strictObject({ code: Id, text: Text })).describe("What makes a document useful, the most important first. The text is English, and `code` is for a translation"),
  template: Text.describe("An outline in Markdown to fill in"),
  operations: z.strictObject({ preview: z.literal("previewDocument"), add: z.literal("addDocument") }).describe("How a document gets in. Both are for an Admin. Nothing gets in by itself: neither this guide nor a preview or a conversation submits anything"),
})
export type DocumentGuide = z.infer<typeof DocumentGuide>

// - running: it is being written.
// - completed: it is whole.
// - interrupted: the member stopped it. What was written until then stays.
// - failed: it broke off, see `failure`. What was written until then stays, and nobody repeats it by itself.
export const MessageState = { Running: "running", Completed: "completed", Interrupted: "interrupted", Failed: "failed" } as const
export type MessageState = ValueOf<typeof MessageState>

export const Citation = z.strictObject({
  number: z.int().positive().describe("The text has it as `[[cite:1]]`, right after what rests on it"),
  link: EvidenceLink.describe("The Ticket, the Belief or the exact lines of a capture"),
  excerpt: Text.nullable().describe("The recorded words that it rests on. Null if the title has them"),
})
export type Citation = z.infer<typeof Citation>

const ANSWER_TEXT = "The text so far. Empty until the first word is there. Simple Markdown that a model wrote, exactly as it wrote it, except for the citations. `[[cite:1]]` is the entry of `citations` with that number. `[[cite:?]]` stands where the model cited something that it was never given: show there that no evidence backs it. Nothing else is a citation, also not `[1]`. A valid citation says which record was read, and not that the record proves the sentence. Replace the citations before you read the Markdown. The text is foreign: show no HTML of it, load no image and follow no link that it names"
const answer = {
  id: Id,
  role: z.literal("assistant"),
  text: z.string().describe(ANSWER_TEXT),
  citations: z.array(Citation).describe("Every verified citation in `text`, once, by its number. Without any, the answer rests on no record, and it should be shown like that"),
  createdAt: Timestamp,
}
const finished = { ...answer, endedAt: Timestamp }
const CompletedAnswer = z.strictObject({ ...finished, state: z.literal(MessageState.Completed) })
const InterruptedAnswer = z.strictObject({ ...finished, state: z.literal(MessageState.Interrupted) })
export const AssistantAnswer = z.discriminatedUnion("state", [
  z.strictObject({ ...answer, state: z.literal(MessageState.Running) }),
  CompletedAnswer,
  InterruptedAnswer,
  z.strictObject({ ...finished, state: z.literal(MessageState.Failed), failure: ApiFailure.shape.error }),
])
export type AssistantAnswer = z.infer<typeof AssistantAnswer>
export const AssistantQuestion = z.strictObject({ id: Id, role: z.literal("member"), text: Text, createdAt: Timestamp })
export type AssistantQuestion = z.infer<typeof AssistantQuestion>
export const AssistantMessage = z.union([AssistantQuestion, AssistantAnswer])
export type AssistantMessage = z.infer<typeof AssistantMessage>

export const ConversationSummary = z.strictObject({
  id: Id,
  title: Text.nullable().describe("What the member called it. Null while it has no name: show the first question"),
  firstQuestion: Text.nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp.describe("When something was last said in it"),
  messageCount: z.int().nonnegative(),
  isAnswering: z.boolean().describe("Whether an answer is being written now. There is at most one"),
})
export type ConversationSummary = z.infer<typeof ConversationSummary>
export const Conversation = z.strictObject({ conversation: ConversationSummary, messages: z.array(AssistantMessage).max(200).describe("The earliest first") })
export type Conversation = z.infer<typeof Conversation>

// The order: `started` first, then any number of `delta` and `citation`, and exactly one of `completed`, `interrupted` and
// `failed` at the end. The text of the answer is every `delta` in order, and the last event has it once more as a whole.
export const AssistantEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("started"), question: AssistantQuestion, answerId: Id.describe("The answer that is being written. Stop it by this ID") }),
  z.strictObject({ type: z.literal("delta"), text: z.string().min(1).describe("Append it exactly as it is") }),
  z.strictObject({ type: z.literal("citation"), citation: Citation }).describe("Comes before the first text that has its number"),
  z.strictObject({ type: z.literal("completed"), answer: CompletedAnswer }),
  z.strictObject({ type: z.literal("interrupted"), answer: InterruptedAnswer }),
  StreamFailed,
])
export type AssistantEvent = z.infer<typeof AssistantEvent>

const CONVERSATIONS = "/api/me/assistant/conversations"
const conversationPath = { conversationId: Id }

export const ASSISTANT_OPERATIONS = {
  listNextSteps: operation({
    method: HttpMethod.Get,
    path: "/api/me/next-steps",
    summary: "What this member can do next, the most helpful first. A recommendation: nothing depends on it, and an empty list says that nothing is left to recommend. Steps of the shared setup are only named to an Admin, who can do them. `GET /api/setup` shows them to everybody",
    response: z.strictObject({ steps: z.array(NextStep) }),
  }),
  getDocumentGuide: operation({
    method: HttpMethod.Get,
    path: "/api/guides/documents",
    summary: "How to prepare a document so that it can be compared with what else is known. It submits nothing",
    response: DocumentGuide,
  }),
  listConversations: operation({ method: HttpMethod.Get, path: CONVERSATIONS, summary: "The own conversations with the assistant, the last used first", query: pageQuery, response: pageOf(ConversationSummary) }),
  createConversation: operation({
    method: HttpMethod.Post,
    path: CONVERSATIONS,
    summary: "Starts an empty one. Nothing is asked yet, and no model is called",
    body: z.strictObject({ title: Text.trim().max(120).nullable().default(null) }),
    response: Conversation,
  }),
  getConversation: operation({ method: HttpMethod.Get, path: `${CONVERSATIONS}/:conversationId`, summary: "One own conversation with its messages, also while an answer is being written", params: conversationPath, response: Conversation }),
  deleteConversation: operation({
    method: HttpMethod.Delete,
    path: `${CONVERSATIONS}/:conversationId`,
    summary: "Deletes it for good with all its messages, and stops an answer that is being written. No Belief and no Ticket ever came from it, so nothing else changes",
    params: conversationPath,
    body: z.strictObject({}),
    response: z.strictObject({ deleted: Id }),
  }),
  askAssistant: operation({
    method: HttpMethod.Post,
    path: `${CONVERSATIONS}/:conversationId/messages`,
    summary:
      "Asks a question and streams the answer. It calls a model, so it costs money. `conflict` while another answer of the conversation or two other ones of the member are being written, or if the conversation is full. A client that leaves does not stop the answer: it is written to its end and stored. After a lost connection read the conversation, and do not ask again",
    answers: AnswerKind.Events,
    errors: [ApiErrorCode.Conflict],
    params: conversationPath,
    body: z.strictObject({ text: Text.max(4000) }),
    response: AssistantEvent,
  }),
  stopAnswer: operation({
    method: HttpMethod.Post,
    path: `${CONVERSATIONS}/:conversationId/messages/:messageId/stop`,
    summary: "Stops an answer that is being written and returns it. What was written stays, and a stream of it ends with `interrupted`. One that has ended stays as it is",
    params: { ...conversationPath, messageId: Id },
    body: z.strictObject({}),
    response: AssistantAnswer,
  }),
}
