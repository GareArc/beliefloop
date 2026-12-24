import { z } from "zod"
import { BeliefDraft, BeliefRef, BeliefState } from "./cognition/belief"

// Only for reading what was recorded before version 0.6, which knew the states Open and Held and could revise a Belief.
// Stored rows and trace events keep their words. Every reader maps them here, and nothing new is accepted through here.

const LEGACY_ACTIVE: ReadonlySet<unknown> = new Set(["open", "held"])

export const isLegacyState = (state: unknown): boolean => LEGACY_ACTIVE.has(state)
export const currentState = (recorded: string): BeliefState =>
  isLegacyState(recorded) ? BeliefState.Active : (recorded as BeliefState)

type Change = (value: unknown) => unknown
const each = (change: Change): Change => value => (Array.isArray(value) ? value.map(change) : value)
// Changes one field of an object, if it is there, and passes everything else on.
export const inside = (key: string, change: Change): Change => value =>
  value !== null && typeof value === "object" && key in value
    ? { ...value, [key]: change((value as Record<string, unknown>)[key]) }
    : value

// A recorded Belief or draft with its state in the words of today. Everything else stays as it is.
export const withCurrentState = inside("state", state => (isLegacyState(state) ? BeliefState.Active : state))
// The same for each draft in the results of a judgment, and in the changes of a maintenance record.
export const withCurrentResults = inside("results", each(inside("outputs", each(inside("draft", withCurrentState)))))
export const withCurrentChanges = inside("changes", each(inside("mutation", inside("draft", withCurrentState))))

// A recorded change of the content of a Belief. No write can do this any more.
export const LEGACY_REVISE = "revise"
export const LegacyRevise = z.strictObject({ type: z.literal(LEGACY_REVISE), target: BeliefRef, draft: BeliefDraft })
export type LegacyRevise = z.infer<typeof LegacyRevise>
