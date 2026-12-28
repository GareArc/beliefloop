import {
  isRecording,
  type ActorRef,
  type BeliefRef,
  type Id,
  type OperationFailure,
  ProjectionProgress,
  ProjectionReadResult,
  type RunStatus,
  SearchResult,
  type Timestamp,
  type TraceEvent,
  TraceEventName,
} from "@beliefloop/contracts"
import { joinCalls } from "./calls"
import { dataOf } from "./links"

export type RecordedSearch = {
  // The capability that was invoked, or `read.search` for the common search.
  operation: string
  // Null if its input holds no text to search for.
  query: string | null
  hits: BeliefRef[]
  // Empty if the search failed. An index that could not answer says so here.
  contributions: ProjectionReadResult[]
}

export type RunRecord = {
  runId: Id
  causes: Id[]
  actor: ActorRef
  startedAt: Timestamp
  // Null for a run whose end was not recorded.
  end: { at: Timestamp; status: RunStatus; failure: OperationFailure | null } | null
  projections: ProjectionProgress[]
  searches: RecordedSearch[]
}

const SEARCH = "read.search"
const INVOKE = "read.invoke"
const WAIT = "projection.wait"

const fieldOf = (value: unknown, name: string): unknown =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>)[name] : undefined

function textIn(input: unknown): string | null {
  const text = fieldOf(input, "text")
  return typeof text === "string" && text !== "" ? text : null
}

// The facts of one run for a view of it, from its events in order. Null if its start was not recorded, or if it is not one to view. Of its calls it
// shows only those that it knows to be a search, so a call that is added later stays out until somebody decides about it.
export function runRecord(events: TraceEvent[]): RunRecord | null {
  const start = events.find(({ name }) => name === TraceEventName.RunStarted)
  if (!start) return null
  const { invocation } = dataOf([start], TraceEventName.RunStarted)[0]!
  // What the assistant did belongs to the one who asked.
  if (!isRecording(invocation.actor)) return null
  const ended = events.find(({ name }) => name === TraceEventName.RunEnded)
  const calls = joinCalls(events).flatMap(({ start, end }) =>
    start && !start.data.model ? [{ ...start.data, output: end?.data.output }] : [],
  )
  return {
    runId: start.runId,
    causes: invocation.causes,
    actor: invocation.actor,
    startedAt: start.timestamp,
    end: ended ? { at: ended.timestamp, ...dataOf([ended], TraceEventName.RunEnded)[0]! } : null,
    projections: calls.flatMap(({ operation, output }) =>
      operation === WAIT ? (ProjectionProgress.array().safeParse(output).data ?? []) : [],
    ),
    searches: calls.flatMap(({ operation, input, output }): RecordedSearch[] => {
      if (operation === SEARCH) {
        const { hits, contributions } = SearchResult.safeParse(output).data ?? { hits: [], contributions: [] }
        return [{ operation, query: textIn(input), hits, contributions }]
      }
      if (operation !== INVOKE) return []
      const answer = ProjectionReadResult.safeParse(output).data
      const capability = fieldOf(input, "capability")
      return [
        {
          operation: typeof capability === "string" ? capability : operation,
          query: textIn(fieldOf(input, "input")),
          hits: answer?.hits ?? [],
          contributions: answer ? [answer] : [],
        },
      ]
    }),
  }
}
