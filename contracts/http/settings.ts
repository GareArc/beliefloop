import { z } from "zod"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { Access } from "./access"
import { HttpMethod, operation, pageOf, pageQuery } from "./operation"

// What the settings of every area have in common, and the record of who changed them. The configuration service stores
// versions and secrets and knows no business rule. The meaning, the checks and the operations of an area belong to its
// owner, in the file of that owner. The texts of `describe` are part of the OpenAPI document.
//
// Conventions of every area
// - A read tells the version. A write names the version that it was made from, and `conflict` says that somebody was faster.
// - `validateOnly` checks a change and answers as if it was made. Nothing is stored.
// - A secret is never told, not even in part. A write leaves it out to keep it, replaces it or clears it.
// - Resetting brings back the defaults of the product and keeps the secrets. It never brings back an environment variable.
// - The next login, model call, collection or scheduling decision uses the new version. Nothing has to be restarted.

export const SettingsArea = {
  SignIn: "sign_in",
  Workspace: "workspace",
  Models: "models",
  GitHub: "github",
  Runtime: "runtime",
} as const
export type SettingsArea = ValueOf<typeof SettingsArea>

export const ExpectedVersion = z
  .int()
  .nonnegative()
  .describe("The version that this change was made from, as the last read told it. `conflict` if the settings changed since. 0 while nothing was stored yet")

const SecretValue = z.string().trim().min(1).max(4_096)
export const SecretChange = z
  .discriminatedUnion("action", [
    z.strictObject({ action: z.literal("replace"), value: SecretValue }),
    z.strictObject({ action: z.literal("clear") }),
  ])
  .describe("Leave the field out to keep the present value. A cleared secret stays cleared, also if an environment variable still has one")
export type SecretChange = z.infer<typeof SecretChange>

// For a secret without which its area does not work at all, so that nobody clears it by accident.
export const SecretReplacement = SecretChange.options[0]

export const SecretState = z.strictObject({
  isSet: z.boolean().describe("Whether a value is stored that this server can read. It does not say that the value works"),
  isReadable: z.boolean().describe("False if a value is stored under another encryption key. Replace it"),
})
export type SecretState = z.infer<typeof SecretState>

// - default: nothing was ever stored, and the defaults of the product apply.
// - environment: taken over once from the environment of the server. Later changes there have no effect.
// - stored: somebody changed it here.
export const SettingsOrigin = { Default: "default", Environment: "environment", Stored: "stored" } as const
export type SettingsOrigin = ValueOf<typeof SettingsOrigin>

export const settingsMeta = {
  version: z.int().nonnegative().describe("Send it back as `expectedVersion`. 0 while nothing was stored"),
  origin: z.enum(SettingsOrigin).describe("`environment`: taken over once from the environment. Changes there have no effect any more"),
  updatedAt: Timestamp.nullable(),
  updatedBy: Id.nullable().describe("The member who changed it last. Null if it was the server or an operator at its command line"),
}
export const changeOf = <S extends z.ZodRawShape>(fields: S) =>
  z.strictObject({ expectedVersion: ExpectedVersion, validateOnly: z.boolean().default(false).describe("Checks the change and stores nothing"), ...fields })

export const SettingsSummary = z.strictObject({
  area: z.enum(SettingsArea),
  ...settingsMeta,
  secrets: z.record(z.string(), SecretState).describe("Every secret that is stored here, by name. A cleared one is not listed. Never a value"),
})
export type SettingsSummary = z.infer<typeof SettingsSummary>

export const SettingsAction = { Imported: "imported", Updated: "updated", Reset: "reset", Activated: "activated" } as const
export type SettingsAction = ValueOf<typeof SettingsAction>
export const SettingsOutcome = { Applied: "applied", Conflict: "conflict", Refused: "refused" } as const
export type SettingsOutcome = ValueOf<typeof SettingsOutcome>

export const SettingsChange = z.strictObject({
  id: Id,
  area: z.enum(SettingsArea),
  at: Timestamp,
  actor: z.strictObject({ kind: z.enum(["member", "operator", "server"]), memberId: Id.nullable() }),
  action: z.enum(SettingsAction),
  outcome: z.enum(SettingsOutcome).describe("Only `applied` changed anything"),
  version: z.int().positive().nullable().describe("The version that it made. Null if nothing changed"),
  keys: z.array(Text).describe("The names of what changed or should have. Never a value"),
})
export type SettingsChange = z.infer<typeof SettingsChange>

export const SETTINGS_OPERATIONS = {
  listSettings: operation({
    method: HttpMethod.Get,
    path: "/api/settings",
    summary: "The version and the secrets of every area, without any value. Each area has its own operations for the rest",
    access: Access.Admin,
    response: z.strictObject({ areas: z.array(SettingsSummary) }),
  }),
  listSettingsChanges: operation({
    method: HttpMethod.Get,
    path: "/api/settings/changes",
    summary: "Who changed which setting when, the last first. Names and never values",
    access: Access.Admin,
    query: { area: z.enum(SettingsArea).optional(), ...pageQuery },
    response: pageOf(SettingsChange),
  }),
}
