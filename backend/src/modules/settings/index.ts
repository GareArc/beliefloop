import type { z } from "zod"
import { type Id, type JsonValue, OperationError, OperationErrorCode, type Timestamp } from "@beliefloop/contracts"
import type { Clock } from "../../shared/clock"
import type { Log } from "../../shared/log"
import type { SecretVault, SettingsAction, SettingsActor, SettingsStore, SettingsWrite, StoredSettings } from "./ports"

export * from "./ports"

// Versioned settings with encrypted secrets. It knows how to store, seal, compare versions and record who changed what.
// What a setting means, what is valid and what happens when it changes belongs to the owner of the area.
//
// Nothing is cached: every read is the committed version, so the next decision of any process uses it.

export type SettingsDefinition<V extends JsonValue> = {
  // Names the area in the store and in the records. Never change it.
  area: string
  // The shape of the values, for what is stored and for what is written. It holds no secret.
  values: z.ZodType<V>
  // What applies while nothing is stored, and after a reset.
  defaults: V
}

export type SecretReading = { isReadable: boolean }
export type CurrentSettings<V> = {
  version: number
  origin: "default" | "environment" | "stored"
  values: V
  // Every secret that is stored and can be read, by name. It leaves the server only on its way to the service that it is for.
  secrets: Readonly<Record<string, string>>
  // Every secret that is stored, also one that another key sealed.
  stored: Readonly<Record<string, SecretReading>>
  // The sealed text of every stored secret. It is another one each time that the secret is stored, also with the same value, so
  // an owner can tell whether that happened. It stays in this process like the secret itself.
  sealed: Readonly<Record<string, string>>
  updatedAt: Timestamp | null
  updatedBy: SettingsActor | null
}

export type SecretChange = { action: "replace"; value: string } | { action: "clear" }
export type SettingsChangeInput<V> = {
  actor: SettingsActor
  expectedVersion: number
  // The whole next values. Those of the present version stay if it is left out.
  values?: V
  // One that is left out stays as it is.
  secrets?: Record<string, SecretChange | undefined>
  action?: Extract<SettingsAction, "updated" | "reset" | "activated">
}
// A prepared change, checked and not stored. `next` is what would apply. An owner whose change belongs together with other
// records hands `write` to a store of its own, which writes all of it in one transaction.
export type PreparedSettings<V> = { next: CurrentSettings<V>; write: SettingsWrite }

export type Settings<V extends JsonValue> = {
  readonly area: string
  readonly defaults: V
  // `read` replaces the ordinary read inside of a transaction of an owner, which decides something by it.
  current(read?: SettingsStore["read"]): Promise<CurrentSettings<V>>
  // Checks the shape and seals the secrets. Rejects with `invalid_input`, and with `misconfigured` if a secret has to be
  // stored and the server has no key for it. The owner checks the meaning of `next` before it commits.
  prepare(change: SettingsChangeInput<V>): Promise<PreparedSettings<V>>
  // Null if another version stands there meanwhile. Then nothing changed, and the conflict is recorded.
  commit(prepared: PreparedSettings<V>): Promise<CurrentSettings<V> | null>
  // Both in one, with the check of the owner between them. What `check` throws is recorded as a refusal, by its keys alone.
  change(change: SettingsChangeInput<V>, check?: (next: CurrentSettings<V>) => Promise<void> | void): Promise<CurrentSettings<V> | null>
  // Takes over what the environment of an earlier version of this server held, at most once: it does nothing if any version
  // was stored. So a value that was cleared later never comes back. `from` returns null if the environment holds nothing.
  // Without a key for the secrets nothing is stored, and what it returned applies in this process only.
  importOnce(from: () => { values: V; secrets: Record<string, string | undefined> } | null): Promise<"imported" | "present" | "nothing" | "not_stored">
}

// `correlationId` names the present request, or nothing outside of one.
export type SettingsPorts = { store: SettingsStore; vault: SecretVault | null; clock: Clock; log: Log; correlationId?: () => Id | null }

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)
const placeOf = (area: string, name: string) => `${area}.${name}`

// The names of the top-level values that differ, and of the secrets that were replaced or cleared.
function changedKeys(before: JsonValue, after: JsonValue, secrets: string[]): string[] {
  const [one, other] = [before, after].map(value => (value && typeof value === "object" && !Array.isArray(value) ? value : { value }) as Record<string, JsonValue>) as [Record<string, JsonValue>, Record<string, JsonValue>]
  const names = [...new Set([...Object.keys(one), ...Object.keys(other)])]
  return [...names.filter(name => !Bun.deepEquals(one[name], other[name])), ...secrets].toSorted()
}

export function createSettings({ store, vault, clock, log, correlationId = () => null }: SettingsPorts) {
  function define<V extends JsonValue>({ area, values: schema, defaults }: SettingsDefinition<V>): Settings<V> {
    // Only while no version is stored. See `importOnce`.
    let unstored: CurrentSettings<V> | null = null
    const initial: CurrentSettings<V> = { version: 0, origin: "default", values: defaults, secrets: {}, stored: {}, sealed: {}, updatedAt: null, updatedBy: null }

    function open(found: StoredSettings): CurrentSettings<V> {
      const parsed = schema.safeParse(found.values)
      // Another version of this server wrote something that this one does not understand. No guess is safe here.
      if (!parsed.success) throw new OperationError(OperationErrorCode.Misconfigured, `The stored settings of ${area} cannot be read by this version`)
      const opened = Object.entries(found.secrets).map(([name, sealed]) => [name, vault?.open(placeOf(area, name), sealed) ?? null] as const)
      return {
        version: found.version,
        origin: found.isImported ? "environment" : "stored",
        values: parsed.data,
        secrets: Object.fromEntries(opened.flatMap(([name, value]) => (value === null ? [] : [[name, value]]))),
        stored: Object.fromEntries(opened.map(([name, value]) => [name, { isReadable: value !== null }])),
        sealed: found.secrets,
        updatedAt: found.updatedAt,
        updatedBy: found.updatedBy,
      }
    }

    async function current(read: SettingsStore["read"] = store.read): Promise<CurrentSettings<V>> {
      const found = await read(area)
      return found ? open(found) : (unstored ?? initial)
    }

    async function build({ actor, expectedVersion, values, secrets = {}, action = "updated" }: Omit<SettingsChangeInput<V>, "action"> & { action?: SettingsAction }): Promise<PreparedSettings<V>> {
      const found = await store.read(area)
      const before = found ? open(found) : (unstored ?? initial)
      const parsed = schema.safeParse(values ?? before.values)
      if (!parsed.success) throw invalid(parsed.error.issues.map(({ path, message }) => `${path.join(".")} ${message}`.trim()).join("; "))
      const changes = Object.entries(secrets).flatMap(([name, change]) => (change ? [[name, change] as const] : []))
      // What applies in this process only becomes durable with the first version.
      const sealed: Record<string, string> = { ...(found?.secrets ?? {}) }
      const carried = found ? [] : Object.entries(before.secrets).filter(([name]) => !secrets[name]).map(([name, value]) => [name, { action: "replace" as const, value }] as const)
      for (const [name, change] of [...carried, ...changes]) {
        if (change.action === "clear") delete sealed[name]
        else if (vault) sealed[name] = vault.close(placeOf(area, name), change.value)
        else throw new OperationError(OperationErrorCode.Misconfigured, "SETTINGS_ENCRYPTION_KEY is required to store a secret")
      }
      const [at, version] = [clock.now().toISOString(), expectedVersion + 1]
      const next: StoredSettings = { area, version, values: parsed.data, secrets: sealed, isImported: action === "imported", updatedAt: at, updatedBy: actor }
      const keys = changedKeys(before.values, parsed.data, changes.map(([name]) => name))
      return { next: open(next), write: { expectedVersion, next, record: { area, at, actor, action, outcome: "applied", version, keys, correlationId: correlationId() } } }
    }

    async function commit({ next, write }: PreparedSettings<V>): Promise<CurrentSettings<V> | null> {
      if (!(await store.write(write))) return null
      unstored = null
      const { version, action, keys } = write.record
      log("settings_changed", { area, version, action, keys })
      return next
    }

    return {
      area,
      defaults,
      current,
      prepare: build,
      commit,

      async change(change, check) {
        const prepared = await build(change)
        // A stale change is told as such, and not as an invalid one.
        const { version } = await current()
        if (version === change.expectedVersion) {
          try {
            await check?.(prepared.next)
          } catch (error) {
            await store.record({ ...prepared.write.record, outcome: "refused", version: null })
            throw error
          }
        }
        return commit(prepared)
      },

      async importOnce(from) {
        if (await store.read(area)) return "present"
        const found = from()
        if (!found) return "nothing"
        const secrets = Object.fromEntries(Object.entries(found.secrets).flatMap(([name, value]) => (value ? [[name, value]] : []))) as Record<string, string>
        if (!vault) {
          unstored = { ...initial, origin: "environment", values: schema.parse(found.values), secrets, stored: Object.fromEntries(Object.keys(secrets).map(name => [name, { isReadable: true }])) }
          return "not_stored"
        }
        const replaced = Object.fromEntries(Object.entries(secrets).map(([name, value]) => [name, { action: "replace" as const, value }]))
        const prepared = await build({ actor: { kind: "server" }, expectedVersion: 0, values: found.values, secrets: replaced, action: "imported" })
        // Of two processes that start at once, one imports. The other one finds it.
        return (await commit(prepared)) ? "imported" : "present"
      },
    }
  }

  return {
    define,
    records: store.records,
    // Every area that was ever stored, with what can be told about it without knowing what it means.
    async overview() {
      const readable = ([name, sealed]: [string, string], area: string) => [name, { isReadable: (vault?.open(placeOf(area, name), sealed) ?? null) !== null }] as const
      return (await store.list()).map(({ area, version, isImported, updatedAt, updatedBy, secrets }) => ({
        area,
        version,
        origin: isImported ? ("environment" as const) : ("stored" as const),
        updatedAt,
        updatedBy,
        stored: Object.fromEntries(Object.entries(secrets).map(entry => readable(entry, area))) as Record<string, SecretReading>,
      }))
    },
  }
}
export type SettingsService = ReturnType<typeof createSettings>
