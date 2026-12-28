import { type Id, type ReadOutcome, ReadStatus } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, type Handlers, type TOPIC_OPERATIONS, type TopicSummary } from "@beliefloop/contracts/http"
import type { Topics } from "../modules/topics"

// A pending Topic is private, so it gets the same answer as one that does not exist.
function found<T>(read: ReadOutcome<T>): T {
  if (read.status === ReadStatus.Ok) return read.value
  throw new ApiError(ApiErrorCode.NotFound, "There is no such Topic")
}

export function createTopicHandlers(topics: Pick<Topics, "list" | "get" | "pin">): Handlers<typeof TOPIC_OPERATIONS> {
  return {
    async listTopics({ query: { text, pinned, limit, offset }, viewerId }) {
      const { topics: items, total } = await topics.list({ viewerId, text, pinned, limit, offset })
      return { items, total, limit, offset }
    },
    getTopic: async ({ params: { topicId }, viewerId }) => found(await topics.get(topicId, viewerId)),
    pinTopic: async ({ params: { topicId }, body: { pinned }, viewerId }) => found(await topics.pin(topicId, viewerId, pinned)),
  }
}

// For the global search.
export const createTopicSearch =
  (topics: Pick<Topics, "list">) =>
  async (text: string, viewerId: Id, limit: number): Promise<{ items: TopicSummary[]; total: number }> => {
    const { topics: items, total } = await topics.list({ viewerId, text, limit, offset: 0 })
    return { items, total }
  }
