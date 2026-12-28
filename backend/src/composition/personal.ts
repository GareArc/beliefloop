import { createPersonalHandlers } from "../application/personal"
import { createSessionHandlers } from "../application/sessions"
import { createPersonalStore } from "../infrastructure/postgres/personal-store"
import { createSignInHistory } from "../infrastructure/postgres/sign-in-history"
import { createPersonal } from "../modules/personal"
import type { Identified } from "./identity"
import type { Foundation } from "./platform"

export type PersonalParts = Pick<Foundation, "clock" | "database"> & Pick<Identified, "sessions">

// What belongs to one member alone: the preferences, the saved filters and where they are signed in (#120, #121).
export function createPersonalPart({ clock, database, sessions }: PersonalParts) {
  return {
    ...createPersonalHandlers(createPersonal({ store: createPersonalStore(database), clock })),
    ...createSessionHandlers(sessions && { sessions, history: createSignInHistory(database) }),
  }
}
