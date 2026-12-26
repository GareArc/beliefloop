import type { Examples } from "./examples"
import type { SETTINGS_OPERATIONS } from "./settings"

const at = (minute: number) => `2026-12-20T09:${String(minute).padStart(2, "0")}:00.000Z`
const readable = { isSet: true, isReadable: true }
const member = { kind: "member" as const, memberId: "alex" }
const server = { kind: "server" as const, memberId: null }

// An installation that took its first settings over from the environment. Later an Admin replaced the key of the model, and
// a second Admin was too late with another change.
export const SETTINGS_EXAMPLES: Pick<Examples, keyof typeof SETTINGS_OPERATIONS> = {
  listSettings: {
    response: {
      areas: [
        { area: "github", version: 1, origin: "environment", updatedAt: at(0), updatedBy: null, secrets: { token: readable } },
        { area: "models", version: 2, origin: "stored", updatedAt: at(20), updatedBy: "alex", secrets: { acme: readable, deepseek: readable } },
        { area: "runtime", version: 0, origin: "default", updatedAt: null, updatedBy: null, secrets: {} },
        { area: "sign_in", version: 1, origin: "environment", updatedAt: at(0), updatedBy: null, secrets: { clientSecret: readable } },
        { area: "workspace", version: 0, origin: "default", updatedAt: null, updatedBy: null, secrets: {} },
      ],
    },
  },
  listSettingsChanges: {
    query: {},
    response: {
      items: [
        { id: "5", area: "models", at: at(21), actor: { kind: "member", memberId: "robin" }, action: "updated", outcome: "conflict", version: null, keys: ["roles"] },
        { id: "4", area: "models", at: at(20), actor: member, action: "updated", outcome: "applied", version: 2, keys: ["deepseek"] },
        { id: "3", area: "sign_in", at: at(0), actor: server, action: "imported", outcome: "applied", version: 1, keys: ["allowedDomain", "clientId", "clientSecret"] },
        { id: "2", area: "models", at: at(0), actor: server, action: "imported", outcome: "applied", version: 1, keys: ["deepseek"] },
        { id: "1", area: "github", at: at(0), actor: server, action: "imported", outcome: "applied", version: 1, keys: ["token"] },
      ],
      total: 5,
      limit: 50,
      offset: 0,
    },
  },
}
