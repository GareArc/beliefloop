import { z } from "zod"
import { Id, Text } from "../primitives"
import { HttpMethod, operation, pageOf, pageQuery, queryFlag } from "./operation"

// Topics. Owner: Topic Lifecycle in M6. Only active Topics ever appear.

const Count = z.int().nonnegative()

export const TopicSummary = z.strictObject({
  id: Id,
  name: Text,
  description: Text.nullable(),
  // Distinct published Tickets, open and resolved.
  findings: Count,
  // Distinct Beliefs that those Tickets adopted, by what they are now.
  beliefs: z.strictObject({ active: Count, retired: Count }),
  // Priority findings that the viewer has not read.
  unreadPriority: Count,
  // Personal to the viewer.
  isPinned: z.boolean(),
})
export type TopicSummary = z.infer<typeof TopicSummary>

const topicId = { topicId: Id }

export const TOPIC_OPERATIONS = {
  listTopics: operation({
    method: HttpMethod.Get,
    path: "/api/topics",
    summary: "Active Topics. Pinned ones come first, then those with the most findings",
    query: { text: Text.optional(), pinned: queryFlag.optional(), ...pageQuery },
    response: pageOf(TopicSummary),
  }),
  getTopic: operation({ method: HttpMethod.Get, path: "/api/topics/:topicId", summary: "One active Topic. Its findings are `GET /api/findings?topic=<id>`", params: topicId, response: TopicSummary }),
  pinTopic: operation({ method: HttpMethod.Put, path: "/api/topics/:topicId/pin", summary: "Pins or unpins it for the viewer", params: topicId, body: z.strictObject({ pinned: z.boolean() }), response: TopicSummary }),
}
