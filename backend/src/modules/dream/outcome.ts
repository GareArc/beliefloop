import { z } from "zod"
import { BeliefRef, Id, Text, TRACE_EVENT_DATA, type TraceEvent, TraceEventName, type ValueOf } from "@beliefloop/contracts"

// The one operation that surrounds everything a maintenance run does. Its start holds a MaintenanceTarget and its end a
// MaintenanceOutcome, so a run that decided to change nothing is as visible as one that wrote.
export const MAINTAIN = "dream.maintain"

// Why somebody looks at this Belief: chance, a new version of a guidance document that created it, or a premise of it
// that was retired.
export const MaintenanceTrigger = { Sample: "sample", Guidance: "guidance", Dependent: "dependent" } as const
export type MaintenanceTrigger = ValueOf<typeof MaintenanceTrigger>

export const MaintenanceTarget = z.strictObject({
  target: BeliefRef,
  trigger: z.enum(MaintenanceTrigger),
  // The version whose admission asked for this check. Null for any other trigger.
  guidance: z.strictObject({ document: Text, version: z.int().positive() }).nullable(),
})
export type MaintenanceTarget = z.infer<typeof MaintenanceTarget>

export const MaintenanceResult = {
  // Checked, and nothing is to be changed. This includes every doubt.
  Unchanged: "unchanged",
  Retired: "retired",
  // Equivalent inferences became one.
  Consolidated: "consolidated",
  // Somebody else retired a record while Dream looked at it, so nothing was written.
  Skipped: "skipped",
} as const
export type MaintenanceResult = ValueOf<typeof MaintenanceResult>

export const MaintenanceOutcome = z.strictObject({
  result: z.enum(MaintenanceResult),
  reason: Text,
  // The operation that wrote the change. It is the task ID of the run. Null if nothing was written.
  operationId: Id.nullable(),
  // The Beliefs that this commit retired, and those that it created.
  retired: z.array(BeliefRef),
  created: z.array(BeliefRef),
})
export type MaintenanceOutcome = z.infer<typeof MaintenanceOutcome>

// `outcome` is null while the run works and for one that failed.
export type RecordedMaintenanceRun = MaintenanceTarget & { outcome: MaintenanceOutcome | null }

// What one run of Dream was about and what came of it, from the events of that run. Null for any other run, and for one
// whose target is not on record, such as in a capture that left it out.
export function maintenanceIn(events: TraceEvent[]): RecordedMaintenanceRun | null {
  for (const { name, data } of events) {
    if (name !== TraceEventName.CallStarted) continue
    const { callId, operation, input } = TRACE_EVENT_DATA[TraceEventName.CallStarted].parse(data)
    if (operation !== MAINTAIN) continue
    const target = MaintenanceTarget.safeParse(input).data
    if (!target) return null
    const ends = events
      .filter(event => event.name === TraceEventName.CallEnded)
      .map(event => TRACE_EVENT_DATA[TraceEventName.CallEnded].parse(event.data))
    const end = ends.find(ended => ended.callId === callId)
    return { ...target, outcome: end && !end.failure ? MaintenanceOutcome.parse(end.output) : null }
  }
  return null
}
