import { type Belief, refOf } from "../cognition/belief"
import type { ASSISTANT_OPERATIONS, AssistantAnswer, AssistantEvent, AssistantQuestion, Citation, ConversationSummary } from "./assistant"
import { EntityKind, type EvidenceRef, toLink } from "./entity"
import type { Examples, NamedExamples } from "./examples"

type Names = keyof typeof ASSISTANT_OPERATIONS
type Story = { observed: Belief; finding: { id: string; question: string }; ruleSourceId: string }

const at = (second: number) => new Date(Date.UTC(2026, 11, 20, 9, 40, second)).toISOString()

export function assistantExamples({ observed, finding, ruleSourceId }: Story) {
  const cite = (number: number, ref: EvidenceRef, title: string, excerpt: string | null = null): Citation => ({ number, link: toLink(ref, title), excerpt })
  const beliefOf = (belief: Belief) => ({ kind: EntityKind.Belief, belief: refOf(belief) })
  const citations = [
    cite(1, { kind: EntityKind.Source, source: { source_id: ruleSourceId, locator: "L3" } }, "document:upload-rules.md", "Every client accepts uploads of up to 50 MB."),
    cite(2, beliefOf(observed), observed.claim),
    cite(3, { kind: EntityKind.Ticket, ticketId: finding.id }, finding.question),
  ] as [Citation, Citation, Citation]
  const parts = ["The rule allows uploads of up to 50 MB for every client [[cite:1]]. ", "The web gateway refuses more than 20 MB [[cite:2]]. ", "Whether that is intended is an open question [[cite:3]]."] as [string, string, string]
  const text = parts.join("")

  const question: AssistantQuestion = { id: "message-1", role: "member", text: "How large may an upload be?", createdAt: at(0) }
  const answer = { id: "message-2", role: "assistant" as const, createdAt: at(0) }
  const completed = { ...answer, state: "completed" as const, text, citations, endedAt: at(6) }
  const interrupted = { ...answer, state: "interrupted" as const, text: parts[0], citations: citations.slice(0, 1), endedAt: at(2) }
  const error = { code: "unavailable" as const, message: "The model did not answer in time", retryable: true }
  const failed: AssistantAnswer = { ...interrupted, state: "failed", failure: error }

  const summary: ConversationSummary = { id: "conversation-1", title: "Upload limits", firstQuestion: question.text, createdAt: at(0), updatedAt: at(6), messageCount: 2, isAnswering: false }
  const conversation = { conversation: summary, messages: [question, completed] }
  const path = { conversationId: summary.id }

  const started: AssistantEvent = { type: "started", question, answerId: answer.id }
  const steps = parts.flatMap((part, index): AssistantEvent[] => [{ type: "citation", citation: citations[index]! }, { type: "delta", text: part }])
  const broken = [started, ...steps.slice(0, 2)]

  const page = <T>(items: T[]) => ({ items, total: items.length, limit: 50, offset: 0 })
  const target = (operation: "acknowledgeOnboarding" | "addRepository" | "completeSetup" | "listFindings" | "updateProfile" | "getDocumentGuide" | "addDocument", query = {}) => ({ operation, query })

  const examples: Pick<Examples, Names> = {
    // An Admin on the first visit, while the shared setup is as `getSetup` shows it.
    listNextSteps: {
      response: {
        steps: [
          { code: "acknowledge_welcome", scope: "personal", target: target("acknowledgeOnboarding"), count: null },
          { code: "add_repository", scope: "shared", target: target("addRepository"), count: null },
          { code: "complete_setup", scope: "shared", target: target("completeSetup"), count: null },
          { code: "read_priority_findings", scope: "personal", target: target("listFindings", { delivery: "notify", unread: "true" }), count: 1 },
        ],
      },
    },
    getDocumentGuide: {
      response: {
        limits: { extensions: [".md", ".markdown", ".txt"], encoding: "UTF-8", maxBytes: 262144, maxBeliefsPerVersion: 40 },
        advice: [
          { code: "say_what_holds", text: "Write down what the team has agreed on: rules, limits, decisions and who decides." },
          { code: "name_the_scope", text: "Say for each rule where it holds: which product, client, environment, version or time." },
        ],
        template: "# <Subject>\n\n## Rules\n<What has to hold>, for <which product, client or environment>, since <when>.\n",
        operations: { preview: "previewDocument", add: "addDocument" },
      },
    },
    listConversations: { query: {}, response: page([summary]) },
    createConversation: { body: { title: "Upload limits" }, response: { conversation: { ...summary, firstQuestion: null, updatedAt: at(0), messageCount: 0 }, messages: [] } },
    getConversation: { params: path, response: conversation },
    deleteConversation: { params: path, body: {}, response: { deleted: summary.id } },
    askAssistant: { params: path, body: { text: question.text }, response: [started, ...steps, { type: "completed", answer: completed }] },
    stopAnswer: { params: { ...path, messageId: answer.id }, body: {}, response: interrupted },
  }

  const unsupported = "I found no record about a limit for video calls. That does not mean that there is none."
  const named: NamedExamples = {
    listNextSteps: {
      responses: {
        nothingLeft: { summary: "Nothing is left to recommend", value: { steps: [] } },
        firstDocument: {
          summary: "An Admin of an empty workspace",
          value: {
            steps: [
              { code: "prepare_document", scope: "shared", target: target("getDocumentGuide"), count: null },
              { code: "add_document", scope: "shared", target: target("addDocument"), count: null },
              { code: "add_repository", scope: "shared", target: target("addRepository"), count: null },
            ],
          },
        },
        member: { summary: "A member without a title. What the shared setup still needs is not theirs to do", value: { steps: [{ code: "complete_profile", scope: "personal", target: target("updateProfile"), count: null }] } },
      },
    },
    listConversations: { responses: { empty: { summary: "None yet", value: page([]) } } },
    getConversation: {
      responses: {
        answering: { summary: "An answer is being written. Ask again until it has ended", value: { conversation: { ...summary, updatedAt: at(1), isAnswering: true }, messages: [question, { ...answer, state: "running", text: parts[0], citations: citations.slice(0, 1) }] } },
        interrupted: { summary: "The member stopped the answer", value: { conversation: { ...summary, updatedAt: at(2) }, messages: [question, interrupted] } },
        failed: { summary: "The answer broke off", value: { conversation: { ...summary, updatedAt: at(2) }, messages: [question, failed] } },
      },
    },
    askAssistant: {
      responses: {
        interrupted: { summary: "Somebody stopped it with `stopAnswer`", value: [...broken, { type: "interrupted", answer: interrupted }] },
        failed: { summary: "It broke off after the first words", value: [...broken, { type: "failed", error }] },
        withoutEvidence: {
          summary: "No record answers it. The answer says so and cites nothing",
          value: [started, { type: "delta", text: unsupported }, { type: "completed", answer: { ...completed, text: unsupported, citations: [] } }],
        },
      },
      failures: { conflict: { answering: "Another answer of this conversation is being written", full: "This conversation has 200 messages. Start another one." }, unavailable: { noModel: "No model is configured for the assistant" } },
    },
  }
  return { examples, named }
}
