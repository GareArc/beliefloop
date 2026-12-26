import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { z } from "zod"
import { createPaidCallControl } from "../../src/infrastructure/postgres/paid-call-gate"
import { type Database, openDatabase } from "../../src/infrastructure/postgres/database"
import { paidCallControl, settings, settingsChanges } from "../../src/infrastructure/postgres/schema/settings"
import { createSettingsStore } from "../../src/infrastructure/postgres/settings-store"
import { createVault } from "../../src/infrastructure/secrets"
import { createSettings } from "../../src/modules/settings"
import { auditIn } from "../audit"
import { createMigratedDatabase } from "./support"

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())
beforeEach(async () => {
  await migrated.database.db.delete(settings)
  await migrated.database.db.delete(settingsChanges)
})

const KEY = "simulated-settings-key-of-32-characters"
const TOKEN = "simulated-token-do-not-leak"
const Values = z.strictObject({ limit: z.int().positive(), name: z.string() })
const admin = { kind: "member" as const, memberId: "alex" }
const logged: unknown[] = []
// Each call is a server of its own.
const service = (key: string | null = KEY) =>
  createSettings({ store: createSettingsStore(migrated.database), vault: key ? createVault(key) : null, clock: { now: () => new Date("2026-12-20T09:00:00.000Z"), after: () => () => {} }, log: (...entry) => void logged.push(entry) })
const area = (key: string | null = KEY) => service(key).define({ area: "test", values: Values, defaults: { limit: 1, name: "" } })
const imported = () => ({ values: { limit: 5, name: "env" }, secrets: { token: TOKEN } })

describe("settings", () => {
  test("a change reaches every process at once and outlasts a restart, and no secret is stored or logged in the clear", async () => {
    const [one, other] = [area(), area()]
    expect(await other.current()).toMatchObject({ version: 0, origin: "default", values: { limit: 1 } })
    await one.change({ actor: admin, expectedVersion: 0, values: { limit: 2, name: "a" }, secrets: { token: { action: "replace", value: TOKEN } } })
    for (const reader of [other, area()]) expect(await reader.current()).toMatchObject({ version: 1, origin: "stored", values: { limit: 2 }, secrets: { token: TOKEN }, updatedBy: admin })
    const rows = [await migrated.database.db.select().from(settings), await migrated.database.db.select().from(settingsChanges), await service().overview(), logged]
    expect(JSON.stringify(rows)).not.toContain(TOKEN)
  })

  test("of several changes from one version one wins, and the others are told and recorded", async () => {
    const results = await Promise.all([1, 2, 3, 4].map(limit => area().change({ actor: admin, expectedVersion: 0, values: { limit, name: "" } })))
    expect(results.filter(result => result !== null)).toHaveLength(1)
    expect(await area().change({ actor: admin, expectedVersion: 0, values: { limit: 9, name: "" } })).toBeNull()
    expect((await area().current()).version).toBe(1)
    const { items, total } = await service().records({ area: "test", limit: 10, offset: 0 })
    expect([total, items.map(({ outcome }) => outcome).toSorted()]).toEqual([5, ["applied", "conflict", "conflict", "conflict", "conflict"]])
  })

  test("an invalid or refused change leaves the working version and is told by name alone", async () => {
    await area().change({ actor: admin, expectedVersion: 0, values: { limit: 2, name: "" } })
    await expect(area().change({ actor: admin, expectedVersion: 1, values: { limit: -1, name: "" } })).rejects.toMatchObject({ code: "invalid_input" })
    const refuse = () => Promise.reject(new Error("the vendor said no"))
    await expect(area().change({ actor: admin, expectedVersion: 1, values: { limit: 3, name: "" }, secrets: { token: { action: "replace", value: TOKEN } } }, refuse)).rejects.toThrow("said no")
    expect(await area().current()).toMatchObject({ version: 1, values: { limit: 2 }, stored: {} })
    const [last] = (await service().records({ limit: 1, offset: 0 })).items
    expect(last).toMatchObject({ outcome: "refused", version: null, keys: ["limit", "token"] })
  })

  test("the environment is taken over once, and a value that was cleared later never comes back", async () => {
    expect(await Promise.all([area().importOnce(imported), area().importOnce(imported)])).toContain("imported")
    expect(await area().current()).toMatchObject({ version: 1, origin: "environment", secrets: { token: TOKEN } })
    await area().change({ actor: admin, expectedVersion: 1, secrets: { token: { action: "clear" } } })
    const restarted = area()
    expect(await restarted.importOnce(imported)).toBe("present")
    expect(await restarted.current()).toMatchObject({ version: 2, origin: "stored", values: { limit: 5 }, secrets: {}, stored: {} })
  })

  test("without a key the environment applies and is not stored, and no secret can be", async () => {
    const without = area(null)
    expect(await without.importOnce(imported)).toBe("not_stored")
    expect(await without.current()).toMatchObject({ version: 0, origin: "environment", secrets: { token: TOKEN } })
    await expect(without.change({ actor: admin, expectedVersion: 0, values: { limit: 2, name: "" } })).rejects.toMatchObject({ code: "misconfigured" })
    expect(await migrated.database.db.select().from(settings)).toEqual([])
  })

  test("another key reads no secret, says so and never falls back to the environment", async () => {
    await area().importOnce(imported)
    for (const key of ["another-settings-key-of-32-characters", null]) {
      const other = area(key)
      expect(await other.importOnce(imported)).toBe("present")
      expect(await other.current()).toMatchObject({ values: { limit: 5 }, secrets: {}, stored: { token: { isReadable: false } } })
    }
  })

  test("a sealed secret cannot be moved to another setting", async () => {
    const vault = createVault(KEY)
    expect(vault.open("models.a", vault.close("models.b", TOKEN))).toBeNull()
  })
})

describe("the pause of paid calls", () => {
  const controlOf = (database: Database) => createPaidCallControl(database, auditIn(database))
  const change = { by: "alex", at: "2026-12-20T09:00:00.000Z", reason: "too expensive" }

  test("once a pause is acknowledged no call starts in any process, and started calls finish", async () => {
    const processes = [openDatabase(migrated.url), openDatabase(migrated.url)]
    const gates = processes.map(controlOf)
    // Counts the requests that would have cost money.
    let started = 0
    let finished = 0
    const send = async () => {
      started++
      await Bun.sleep(30)
      return ++finished
    }
    let isStopping = false
    const loops = gates.flatMap(gate =>
      [1, 2, 3].map(async () => {
        while (!isStopping) await gate.issue(send).catch(error => expect(error.code).toBe("paused"))
      }),
    )
    await Bun.sleep(150)
    await gates[0]!.pause(change)
    const atAcknowledgment = started
    expect(atAcknowledgment).toBeGreaterThan(0)
    await Bun.sleep(200)
    expect([started, finished]).toEqual([atAcknowledgment, atAcknowledgment])
    await expect(gates[1]!.check()).rejects.toMatchObject({ code: "paused" })
    // It is no state of a process.
    expect(await controlOf(migrated.database).state()).toMatchObject({ isPaused: true, changedBy: "alex", reason: "too expensive" })
    await gates[1]!.release(change)
    await Bun.sleep(100)
    isStopping = true
    await Promise.all(loops)
    expect(started).toBeGreaterThan(atAcknowledgment)
    await Promise.all(processes.map(({ close }) => close()))
  })

  test("without its record or its database nothing is spent", async () => {
    const gate = controlOf(migrated.database)
    await migrated.database.db.delete(paidCallControl)
    const send = () => Promise.reject(new Error("must not be sent"))
    await expect(gate.issue(send)).rejects.toMatchObject({ code: "paused" })
    await gate.release(change)
    await gate.check()
    const closed = openDatabase("postgres://nobody:nothing@127.0.0.1:1/none")
    await expect(controlOf(closed).issue(send)).rejects.toMatchObject({ code: "unavailable" })
    await closed.close()
  })

  test("the failure of a request is the failure of its call", async () => {
    await expect(controlOf(migrated.database).issue(() => Promise.reject(new Error("vendor")))).rejects.toThrow("vendor")
  })
})
