import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { getTableName, sql } from "drizzle-orm"
import {
  type Belief,
  type Commit,
  type CommitFeedEntry,
  OperationError,
  OperationErrorCode,
  ReadStatus,
  type Source,
} from "../../contracts"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import { openDatabase } from "../../src/infrastructure/postgres/database"
import * as canonicalTables from "../../src/infrastructure/postgres/schema/cognition"
import type { WriteTransaction } from "../../src/modules/cognitive-core"
import { commit, belief as exampleBelief, prepared as examplePrepared } from "../contract/examples"
import { contentHash } from "../doubles/cognitive-core"
import { Cut, startProxy } from "./proxy"
import { createMigratedDatabase, spawnApp } from "./support"

const TABLES = Object.values(canonicalTables).map(getTableName)
const NOT_FOUND = { status: ReadStatus.NotFound }
const FINGERPRINT = "request-1"
// With milliseconds, so that a column that drops them cannot pass.
const INSTANT = "2026-01-05T09:00:00.123Z"
// Too long for an index entry, and random, because PostgreSQL compresses.
const LONG_ID = Array.from({ length: 500 }, () => crypto.randomUUID()).join("")

const belief = (overrides: Partial<Belief> = {}) => exampleBelief({ recorded_at: INSTANT, ...overrides })
const prepared = (id: string, text: string, overrides: Partial<Source> = {}) =>
  examplePrepared(id, text, { captured_at: INSTANT, ...overrides })

type Stores = ReturnType<typeof createCanonicalStores>
type Recorded = CommitFeedEntry & { requestFingerprint: string }

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
let stores: Stores

beforeEach(async () => {
  migrated = await createMigratedDatabase()
  stores = createCanonicalStores(migrated.database)
})

afterEach(() => migrated.drop())

function entry(watermark: number, revisions: Belief[], overrides: Partial<Commit> = {}): Recorded {
  const changes = revisions.map(({ id, revision }) => ({
    before: revision === 1 ? null : { belief_id: id, revision: revision - 1 },
    after: { belief_id: id, revision },
  }))
  const recorded = { ...commit, operation_id: `op-${watermark}`, watermark, changes, ...overrides }
  return { commit: recorded, revisions, requestFingerprint: FINGERPRINT }
}

const record = (...revisions: Belief[]) =>
  stores.unitOfWork.write(async ({ nextWatermark, log }) => {
    const recorded = entry(nextWatermark, revisions)
    await log.append(recorded)
    return recorded
  })

const ok = <T>(value: T) => ({ status: ReadStatus.Ok, value })
const ref = (belief_id: string, revision: number) => ({ belief_id, revision })

async function contents(): Promise<Record<string, unknown[]>> {
  const rows = TABLES.map(async name => {
    const found = await migrated.database.db.execute(sql`select to_jsonb(t) as row from ${sql.identifier(name)} t order by 1`)
    return [name, found.map(({ row }) => row)] as const
  })
  return Object.fromEntries(await Promise.all(rows))
}

async function expectRejectedWithoutResidue(write: (transaction: WriteTransaction) => Promise<unknown>) {
  const before = await contents()
  const error = await stores.unitOfWork.write(write).then(
    () => new Error("It did not fail"),
    error => error,
  )
  expect(error).toBeInstanceOf(OperationError)
  expect(await contents()).toEqual(before)
  return error as OperationError
}

describe("reads", () => {
  test("start from an empty Belief Space", async () => {
    expect(await stores.log.snapshot()).toEqual({ watermark: 0, heads: [] })
    expect(await stores.log.read({ after: 0, limit: 10 })).toEqual([])
  })

  test("return every recorded field, and the commit of each exact revision", async () => {
    const basis = { source_refs: [{ source_id: "S-1", locator: "L2-L3" }], premise_refs: [ref("B-0", 3)], reason: "Both" }
    const observed = belief({ id: "B-1", basis })
    const inferred = belief({ id: "B-2", kind: "inferred", state: "open", confidence: "low" })
    const first = entry(1, [inferred, observed], { causes: ["signal-2", "signal-1"] })
    await stores.unitOfWork.write(({ log }) => log.append(first))
    const retired = { ...observed, revision: 2, state: "retired", retirement_reason: "Superseded" } as const
    const second = await record(retired, belief({ id: "B-3" }))

    const entries = [first, second].map(({ commit, revisions }) => ({ commit, revisions }))
    expect(await stores.log.read({ after: 0, limit: 10 })).toEqual(entries)
    expect(await stores.log.read({ after: 0, limit: 1 })).toEqual(entries.slice(0, 1))
    expect(await stores.log.read({ after: 1, limit: 10 })).toEqual(entries.slice(1))
    expect(await stores.log.read({ after: 2, limit: 10 })).toEqual([])
    expect(await stores.log.snapshot()).toEqual({ watermark: 2, heads: [inferred, retired, belief({ id: "B-3" })] })

    expect(await stores.beliefs.get(ref("B-1", 1))).toEqual(ok({ belief: observed, head: ref("B-1", 2) }))
    expect(await stores.beliefs.get(ref("B-1", 2))).toEqual(ok({ belief: retired, head: ref("B-1", 2) }))
    expect(await stores.log.findCommitOf(ref("B-1", 1))).toEqual(ok(first.commit))
    expect(await stores.log.findCommitOf(ref("B-1", 2))).toEqual(ok(second.commit))
    expect(await stores.log.findCommit("op-1")).toEqual(ok(first.commit))
    expect(await stores.log.findOperation("op-1")).toEqual(ok({ commit: first.commit, requestFingerprint: FINGERPRINT }))
  })

  test("say so when nothing has that exact reference", async () => {
    await record(belief())
    for (const missing of [ref("B-1", 2), ref("B-404", 1), ref("B-1", Number.MAX_SAFE_INTEGER)]) {
      expect(await stores.beliefs.get(missing)).toEqual(NOT_FOUND)
      expect(await stores.log.findCommitOf(missing)).toEqual(NOT_FOUND)
    }
    expect(await stores.log.findCommit("op-404")).toEqual(NOT_FOUND)
    expect(await stores.log.findOperation("op-404")).toEqual(NOT_FOUND)
    expect(await stores.sources.findSource("S-404")).toEqual(NOT_FOUND)
    expect(await stores.sources.findCapture("S-404")).toEqual(NOT_FOUND)
  })

  test("never turn an outage into a missing record", async () => {
    const url = new URL(migrated.url)
    url.port = "1"
    const unreachable = openDatabase(url.href)
    const { beliefs, sources, log, unitOfWork } = createCanonicalStores(unreachable)
    const calls: (() => Promise<unknown>)[] = [
      () => beliefs.get(ref("B-1", 1)),
      () => sources.findSource("S-1"),
      () => sources.findCapture("S-1"),
      () => log.findCommit("op-1"),
      () => log.findOperation("op-1"),
      () => log.findCommitOf(ref("B-1", 1)),
      () => log.read({ after: 0, limit: 1 }),
      () => log.snapshot(),
      () => unitOfWork.write(async () => {}),
    ]
    for (const call of calls) await expect(call()).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
    await unreachable.close()
  })

  test("report a missing Belief Space row instead of assuming an empty one", async () => {
    await migrated.database.db.execute(sql`delete from belief_space`)
    const missing = { code: OperationErrorCode.Misconfigured }
    await expect(stores.log.snapshot()).rejects.toMatchObject(missing)
    await expect(record(belief())).rejects.toMatchObject(missing)
  })
})

test("recovers binary captures, their metadata and the cited locator after a restart", async () => {
  const everyByte = Uint8Array.from({ length: 256 }, (_, index) => index)
  const { source } = prepared("S-image", "", { media_type: "image/png", content_hash: contentHash(everyByte) })
  const image = { source: { ...source, origin: { location: "example/logo.png", version: "4a1f" } }, bytes: everyByte }
  const empty = prepared("S-empty", "")
  const text = prepared("S-text", "one\ntwo\n")
  const basis = { source_refs: [{ source_id: "S-image" }, { source_id: "S-text", locator: "L2" }], premise_refs: [], reason: "Read" }

  const restartApp = async () => {
    const app = spawnApp({ DATABASE_URL: migrated.url })
    await app.waitUntilListening()
    expect((await app.exit("SIGTERM")).code).toBe(0)
  }
  await restartApp()
  await stores.unitOfWork.write(async ({ sources, log }) => {
    await sources.add([image, empty, text])
    await log.append(entry(1, [belief({ basis })]))
  })
  await migrated.database.close()
  await restartApp()

  migrated.database = openDatabase(migrated.url)
  const reopened = createCanonicalStores(migrated.database)
  for (const capture of [image, empty, text]) {
    expect(await reopened.sources.findCapture(capture.source.id)).toEqual(ok(capture))
    expect(await reopened.sources.findSource(capture.source.id)).toEqual(ok(capture.source))
  }
  const recovered = await reopened.sources.findCapture("S-image")
  expect(recovered.status === ReadStatus.Ok && contentHash(recovered.value.bytes)).toBe(image.source.content_hash)
  expect(await reopened.beliefs.get(ref("B-1", 1))).toMatchObject({ value: { belief: { basis } } })
})

describe("a write that fails", () => {
  // One commit that touches every canonical table, with an insert and an update of a head.
  const writeEverything = async ({ nextWatermark, sources, log }: WriteTransaction) => {
    await sources.add([prepared("S-2", "two")])
    await log.append(entry(nextWatermark, [belief({ revision: 2 }), belief({ id: "B-2" })]))
  }

  beforeEach(async () => {
    await stores.unitOfWork.write(({ sources }) => sources.add([prepared("S-1", "one")]))
    await record(belief())
  })

  test.each(TABLES)("leaves nothing behind when the database fails at %s", async table => {
    await migrated.database.db.execute(sql`
      create function fail() returns trigger language plpgsql as $$ begin raise exception 'injected'; end $$`)
    await migrated.database.db.execute(sql`
      create trigger fail after insert or update on ${sql.identifier(table)} for each row execute function fail()`)
    expect((await expectRejectedWithoutResidue(writeEverything)).message).toContain("P0001")

    await migrated.database.db.execute(sql`drop trigger fail on ${sql.identifier(table)}`)
    await stores.unitOfWork.write(writeEverything)
    expect((await stores.log.snapshot()).watermark).toBe(2)
  })

  test("leaves nothing behind when the caller rejects after its writes", async () => {
    const refused = new OperationError(OperationErrorCode.Refused, "no")
    const error = await expectRejectedWithoutResidue(async transaction => {
      await writeEverything(transaction)
      throw refused
    })
    expect(error).toBe(refused)
  })

  const revision = (overrides: Partial<Belief>) => entry(2, [belief(overrides)])
  const PROBLEMS: [string, Recorded][] = [
    ["a watermark that was already used", { ...revision({ id: "B-2" }), commit: entry(1, [belief({ id: "B-2" })]).commit }],
    ["a watermark that skips one", entry(3, [belief({ id: "B-2" })])],
    ["an operation ID that was already used", entry(2, [belief({ id: "B-2" })], { operation_id: "op-1" })],
    ["a revision that already exists", revision({ claim: "Rewritten" })],
    ["a revision that skips one", revision({ revision: 3 })],
    ["a later revision of an unknown Belief", revision({ id: "B-404", revision: 2 })],
    ["no change at all", entry(2, [])],
    ["an ID that is too long for the index", revision({ id: LONG_ID })],
    ["text that cannot be stored exactly", revision({ id: "B-2", claim: "secret\ud800" })],
    ["a reason that cannot be stored exactly", revision({ id: "B-2", basis: { ...belief().basis, reason: "secret\u0000" } })],
  ]
  test.each(PROBLEMS)("refuses %s", async (_, bad) => {
    const error = await expectRejectedWithoutResidue(async ({ sources, log }) => {
      await sources.add([prepared("S-2", "two")])
      await log.append(bad)
    })
    expect(error.code).toBe(OperationErrorCode.InvalidInput)
    expect(Bun.inspect(error)).not.toContain("secret")
  })

  const NEW_PAIR = [belief({ id: "B-2" }), belief({ id: "B-3" })]
  const MISMATCHES: [string, Recorded][] = [
    ["fewer revisions than changes", { ...entry(2, [belief({ id: "B-2" }), belief({ id: "B-3" })]), revisions: [belief({ id: "B-2" })] }],
    ["more revisions than changes", { ...revision({ id: "B-2" }), revisions: [belief({ id: "B-2" }), belief({ id: "B-3" })] }],
    ["a revision of another Belief than in the change", { ...revision({ id: "B-2" }), revisions: [belief({ id: "B-3" })] }],
    ["another revision number than in the change", { ...revision({ id: "B-1", revision: 2 }), revisions: [belief({ id: "B-1", revision: 3 })] }],
    ["revisions in another order than the changes", { ...entry(2, NEW_PAIR), revisions: NEW_PAIR.toReversed() }],
    // Joined with commas, both sides read `A@1,B@1`.
    ["one ID that looks like two references", { ...entry(2, [belief({ id: "A" }), belief({ id: "B" })]), revisions: [belief({ id: "A@1,B" })] }],
    ["two references that look like one ID", { ...entry(2, [belief({ id: "A@1,B" })]), revisions: [belief({ id: "A" }), belief({ id: "B" })] }],
  ]
  // The message shows that the comparison refused it, and not only a foreign key later on.
  test.each(MISMATCHES)("refuses %s", async (_, bad) => {
    const error = await expectRejectedWithoutResidue(async ({ sources, log }) => {
      await sources.add([prepared("S-2", "two")])
      await log.append(bad)
    })
    expect(error.code).toBe(OperationErrorCode.InvalidInput)
    expect(error.message).toBe("The revisions do not match the changes of the commit")
  })

  // Neither value passes through a schema that refuses such text, so these reach the check in the column itself.
  test.each<[string, (transaction: WriteTransaction) => Promise<void>]>([
    ["a media type", ({ sources }) => sources.add([prepared("S-3", "", { media_type: "text/plain;x=secret\u0000" })])],
    ["a fingerprint", ({ log }) => log.append({ ...revision({ id: "B-2" }), requestFingerprint: "secret\ud800" })],
  ])("refuses %s that cannot be stored exactly", async (_, write) => {
    const error = await expectRejectedWithoutResidue(async transaction => {
      await transaction.sources.add([prepared("S-2", "two")])
      await write(transaction)
    })
    expect(error.toFailure()).toMatchObject({ code: OperationErrorCode.InvalidInput, retryable: false })
    expect(error.message).toBe("Text contains a character that cannot be stored exactly")
  })

  test("refuses a second commit in one transaction", async () => {
    await expectRejectedWithoutResidue(async ({ log }) => {
      await log.append(entry(2, [belief({ id: "B-2" })]))
      await log.append(entry(2, [belief({ id: "B-3" })], { operation_id: "op-3" }))
    })
  })

  test("refuses to replace a stored capture", async () => {
    await expectRejectedWithoutResidue(({ sources }) => sources.add([prepared("S-1", "changed")]))
    expect(await stores.sources.findCapture("S-1")).toEqual(ok(prepared("S-1", "one")))
  })
})

describe("a careless caller", () => {
  const broken = entry(7, [belief()])

  test("cannot turn a swallowed store failure into a success", async () => {
    await expectRejectedWithoutResidue(async ({ sources, log }) => {
      await sources.add([prepared("S-1", "one")])
      await log.append(broken).catch(() => {})
    })
  })

  test("cannot keep half of a write that it did not await", async () => {
    let ignored: Promise<unknown> | undefined
    const error = await expectRejectedWithoutResidue(async ({ log }) => {
      ignored = log.append(entry(1, [belief()])).catch(() => {})
    })
    await ignored
    expect(error.message).toBe("A store call was not awaited")
    expect((await contents()).commits).toEqual([])
  })

  test("cannot write through the stores after the transaction ended", async () => {
    const escaped = await stores.unitOfWork.write(async transaction => transaction)
    const before = await contents()
    await expect(escaped.sources.add([prepared("S-1", "one")])).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
    await expect(escaped.log.append(entry(1, [belief()]))).rejects.toThrow("already ended")
    expect(await contents()).toEqual(before)
  })

  test("leaves nothing when one of two parallel writes rejects and the other starts later", async () => {
    const ended = Promise.withResolvers<void>()
    let later: Promise<unknown> | undefined
    await expectRejectedWithoutResidue(({ sources, log }) => {
      later = ended.promise.then(() => sources.add([prepared("S-1", "one")]))
      return Promise.all([log.append(broken), later])
    })
    ended.resolve()
    await expect(later).rejects.toThrow("already ended")
    expect((await contents()).sources).toEqual([])
  })
})

describe("two independent connections", () => {
  const WRITES_EACH = 40

  test("produce gapless watermarks that a reader always sees in order", async () => {
    const other = openDatabase(migrated.url)
    const writers = [stores, createCanonicalStores(other)]
    let writing = true
    const observed: number[] = []
    const reader = (async () => {
      while (writing) {
        const entries = await stores.log.read({ after: 0, limit: 2 * WRITES_EACH })
        expect(entries.map(({ commit }) => commit.watermark)).toEqual(entries.map((_, index) => index + 1))
        const { watermark, heads } = await stores.log.snapshot()
        expect(heads).toHaveLength(watermark)
        observed.push(entries.length, watermark)
      }
    })()

    const writes = writers.flatMap(({ unitOfWork }, writer) =>
      Array.from({ length: WRITES_EACH }, (_, index) => {
        const id = `B-${writer}-${index}`
        const write = (fail: boolean) =>
          unitOfWork.write(async ({ nextWatermark, log }) => {
            await log.append(entry(nextWatermark, [belief({ id })], { operation_id: id }))
            if (fail) throw new RangeError("rolled back")
            return nextWatermark
          })
        return write(true).catch(() => write(false))
      }),
    )
    const watermarks = await Promise.all(writes)
    writing = false
    await reader
    await other.close()

    const expected = Array.from({ length: 2 * WRITES_EACH }, (_, index) => index + 1)
    expect(watermarks.sort((a, b) => a - b)).toEqual(expected)
    expect((await stores.log.read({ after: 0, limit: 1000 })).map(({ commit }) => commit.watermark)).toEqual(expected)
    expect(observed).toEqual([...observed].sort((a, b) => a - b))
  }, 20_000)

  test("make the second writer wait, and it then sees what the first one committed", async () => {
    const other = openDatabase(migrated.url)
    const release = Promise.withResolvers<void>()
    const locked = Promise.withResolvers<void>()
    const first = stores.unitOfWork.write(async ({ log }) => {
      await log.append(entry(1, [belief()]))
      locked.resolve()
      await release.promise
    })
    await locked.promise

    let secondStarted = false
    const second = createCanonicalStores(other).unitOfWork.write(async ({ nextWatermark, beliefs, log }) => {
      secondStarted = true
      return [nextWatermark, await beliefs.get(ref("B-1", 1)), await log.findCommit("op-1")]
    })
    await Bun.sleep(200)
    expect(secondStarted).toBe(false)
    expect(await stores.log.snapshot()).toEqual({ watermark: 0, heads: [] })

    release.resolve()
    await first
    const { commit, revisions } = entry(1, [belief()])
    expect(await second).toEqual([2, ok({ belief: revisions[0]!, head: ref("B-1", 1) }), ok(commit)])
    await other.close()
  })
})

test("settles a commit whose answer was lost by its operation ID", async () => {
  const proxy = await startProxy(migrated.url)
  const remote = openDatabase(proxy.url)
  const { unitOfWork } = createCanonicalStores(remote)
  const recorded = entry(1, [belief()])
  proxy.break(Cut.Answer, /commit$|commit\0/i)
  await expect(unitOfWork.write(({ log }) => log.append(recorded))).rejects.toMatchObject({
    code: OperationErrorCode.Unavailable,
    message: "The commit answer was lost. The write may have happened.",
  })
  expect(await stores.log.findCommit("op-1")).toEqual(ok(recorded.commit))
  await remote.close()
  proxy.stop()
}, 20_000)
