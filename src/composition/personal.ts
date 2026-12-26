import { createPersonalHandlers } from "../application/personal"
import { createPersonalStore } from "../infrastructure/postgres/personal-store"
import { createPersonal } from "../modules/personal"
import type { Foundation } from "./platform"

export type PersonalParts = Pick<Foundation, "clock" | "database">

// What belongs to one member alone: the preferences and the saved filters (#120, #121).
export const createPersonalPart = ({ clock, database }: PersonalParts) => createPersonalHandlers(createPersonal({ store: createPersonalStore(database), clock }))
