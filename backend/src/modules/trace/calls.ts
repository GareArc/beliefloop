import { TRACE_EVENT_DATA, type TraceEvent, type TraceEventData, TraceEventName } from "@beliefloop/contracts"

export type RecordedCall = {
  start?: { event: TraceEvent; data: TraceEventData<typeof TraceEventName.CallStarted> }
  end?: { event: TraceEvent; data: TraceEventData<typeof TraceEventName.CallEnded> }
}

const { CallStarted, CallEnded } = TraceEventName

// Joins the events of each physical call by run ID and call ID. An event that was recorded again, for example after an
// uncertain write, or that is passed twice, changes nothing: the one with the lowest sequence counts. The result does
// not depend on the order of `events`.
export function joinCalls(events: TraceEvent[]): RecordedCall[] {
  const calls = new Map<string, RecordedCall>()
  const ordered = events.toSorted((a, b) => a.sequence - b.sequence || (a.runId < b.runId ? -1 : 1))
  for (const event of ordered) {
    if (event.name !== CallStarted && event.name !== CallEnded) continue
    const { callId } = TRACE_EVENT_DATA[event.name].parse(event.data)
    const key = `${event.runId} ${callId}`
    const call = calls.get(key) ?? {}
    calls.set(key, call)
    if (event.name === CallStarted) call.start ??= { event, data: TRACE_EVENT_DATA[CallStarted].parse(event.data) }
    else call.end ??= { event, data: TRACE_EVENT_DATA[CallEnded].parse(event.data) }
  }
  return [...calls.values()]
}

// The `call.started` events without an end, because the process stopped, an unexpected error ended the call or the
// storage lost its end. A model call among them may have been charged, but no charge is known, so `usage` leaves it out.
export function findUnfinishedCalls(events: TraceEvent[]): TraceEvent[] {
  return joinCalls(events).flatMap(({ start, end }) => (start && !end ? [start.event] : []))
}
