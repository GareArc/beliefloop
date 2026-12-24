import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import {
  ActorKind,
  type BeliefRef,
  type Commit,
  type Mutation,
  type MutationBatch,
  MutationResult,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  ReadStatus,
} from "../../contracts"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import { type Database, openDatabase, POOL_SIZE } from "../../src/infrastructure/postgres/database"
import type { CognitiveCore } from "../conformance/cognitive-core"
import { as, batch, draft, prepared } from "../contract/examples"
import { contentsOf, createStoredCore, emptyBeliefSpace, holdSpace } from "./canonical"
import { Cut, startProxy } from "./proxy"
import { createMigratedDatabase } from "./support"

const PROVIDER = as(ActorKind.Provider)
const DREAM = as(ActorKind.Dream)
const INVESTIGATOR = as(ActorKind.Investigator)
const NOT_FOUND = { status: ReadStatus.NotFound }
const MORE_THAN_THE_POOL = 2 * POOL_SIZE + 5
const SECRET = "hunter2"
// The COMMIT statement itself, and not an insert into the table `commits`.
const COMMIT = /commit$|commit\0/i
const LOST_CONNECTION_TIMEOUT_MS = 20_000

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
let core: CognitiveCore

beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())
beforeEach(async () => {
  await emptyBeliefSpace(migrated.database)
  core = createStoredCore(migrated.database)
})

const ok = <T>(value: T) => ({ status: ReadStatus.Ok, value })
const contents = () => contentsOf(migrated.database)
const create = (overrides: Parameters<typeof draft>[0] = {}): Mutation => ({ type: "create", draft: draft(overrides) })
const citing = (...source_ids: string[]) => ({ ...draft().basis, source_refs: source_ids.map(source_id => ({ source_id })) })

function committed(result: MutationResult): Commit {
  if (result.status !== MutationStatus.Committed) throw new Error(`Not committed: ${JSON.stringify(result)}`)
  return result.commit
}

const dreaming = (operation_id: string, ...mutations: Mutation[]) =>
  batch({ ...DREAM, operation_id, sources: undefined, mutations })

async function inferred(): Promise<BeliefRef> {
  const fact = committed(await core.commit(batch(), PROVIDER)).changes[0]!.after
  const basis = { source_refs: [], premise_refs: [fact], reason: "Follows" }
  const write = batch({ ...INVESTIGATOR, operation_id: "op-2", sources: undefined, mutations: [create({ kind: "inferred", basis })] })
  return committed(await core.commit(write, INVESTIGATOR)).changes[0]!.after
}

// Corrects the target: a new Belief, and the old one retired with a link to it.
const correcting = (target: BeliefRef, claim: string): Mutation[] => [
  create({ kind: "inferred", claim }),
  { type: "retire", target, reason: `Now: ${claim}`, replacement: { mutationIndex: 0 } },
]

// Runs the work while its own pool has no other user, and closes the pool.
async function withDatabase<T>(url: string, work: (database: Database) => Promise<T>, callLimitMs?: number): Promise<T> {
  const database = openDatabase(url, callLimitMs)
  try {
    return await work(database)
  } finally {
    await database.close()
  }
}

// Starts all the work while the counter row is held, so that the lock and not the start decides the order.
async function race<T>(start: () => Promise<T>[], writers: number): Promise<T[]> {
  return withDatabase(migrated.url, async database => {
    const space = await holdSpace(database)
    const running = start()
    await space.waitForWriters(writers)
    await space.release()
    return Promise.all(running)
  })
}

describe("competing writers", () => {
  test("many corrections of one Belief have one winner, and the others learn its revision and create nothing", async () => {
    const target = await inferred()
    const results = await withDatabase(migrated.url, other => {
      const cores = [core, createStoredCore(other)]
      const edit = (index: number) =>
        cores[index % 2]!.commit(dreaming(`edit-${index}`, ...correcting(target, `Claim ${index}`)), DREAM)
      return race(() => Array.from({ length: MORE_THAN_THE_POOL }, (_, index) => edit(index)), 2 * POOL_SIZE)
    })

    const head = { ...target, revision: 2 }
    const winners = results.flatMap((result, index) => (result.status === MutationStatus.Committed ? [index] : []))
    expect(winners).toHaveLength(1)
    const conflict = { status: MutationStatus.Conflict, conflicts: [{ target, head }] }
    expect(results.filter(({ status }) => status !== MutationStatus.Committed)).toEqual(
      Array.from({ length: MORE_THAN_THE_POOL - 1 }, () => conflict),
    )
    const replaced_by = committed(results[winners[0]!]!).changes[0]!.after
    expect(await core.get(head)).toMatchObject({ value: { belief: { state: "retired", replaced_by }, head } })
    expect(await core.get(replaced_by)).toMatchObject({ value: { belief: { claim: `Claim ${winners[0]}` } } })
    const { watermark, heads } = await core.snapshot()
    expect(watermark).toBe(3)
    expect(heads.map(({ id }) => id).sort()).toEqual([target.belief_id, replaced_by.belief_id, heads[0]!.id].sort())
  })

  test("one operation submitted many times at the same moment is written once", async () => {
    const results = await withDatabase(migrated.url, other => {
      const cores = [core, createStoredCore(other)]
      const submit = (index: number) => cores[index % 2]!.commit(batch(), PROVIDER)
      return race(() => Array.from({ length: MORE_THAN_THE_POOL }, (_, index) => submit(index)), 2 * POOL_SIZE)
    })
    const original = await core.findCommit("op-1")
    expect(original.status).toBe(ReadStatus.Ok)
    for (const result of results) expect<unknown>(ok(committed(result))).toEqual(original)
    expect(await core.read({ after: 0, limit: 10 })).toHaveLength(1)
  })

  test("two different requests under one operation ID never both succeed", async () => {
    const payloads = ["First", "Second"].map(claim => batch({ mutations: [create({ claim })] }))
    const results = await race(() => payloads.map(payload => core.commit(payload, PROVIDER)), 2)
    expect(results.map(({ status }) => status).sort()).toEqual([MutationStatus.Committed, MutationStatus.IdempotencyMismatch])
    expect((await core.snapshot()).heads).toHaveLength(1)
  })

  test("two captures with one snapshot ID never both succeed", async () => {
    const admissions = ["op-1", "op-2"].map(operation_id => batch({ operation_id }))
    const results = await race(() => admissions.map(admission => core.commit(admission, PROVIDER)), 2)
    expect(results.map(({ status }) => status).sort()).toEqual([MutationStatus.Committed, MutationStatus.Invalid])
  })

  test("more writers than connections all finish, and readers are answered", async () => {
    const first = committed(await core.commit(batch(), PROVIDER))
    const seen = await withDatabase(migrated.url, async elsewhere => {
      const space = await holdSpace(elsewhere)
      const writes = Array.from({ length: MORE_THAN_THE_POOL }, (_, index) =>
        core.commit(dreaming(`write-${index}`, create({ kind: "inferred" })), DREAM),
      )
      await space.waitForWriters(POOL_SIZE)
      // Another process reads at once. This one has no free connection, so its reads wait with the writers.
      expect(await createStoredCore(elsewhere).findCommit("op-1")).toEqual(ok(first))
      const reads = [core.findCommit("op-1"), core.get(first.changes[0]!.after), core.readSource({ source_id: "S-1" })]
      await space.release()
      const watermarks = (await Promise.all(writes)).map(result => committed(result).watermark)
      expect((await Promise.all(reads)).map(({ status }) => status)).toEqual([ReadStatus.Ok, ReadStatus.Ok, ReadStatus.Ok])
      return watermarks
    })
    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: MORE_THAN_THE_POOL }, (_, index) => index + 2))
    const entries = await core.read({ after: 0, limit: 100 })
    const times = entries.map(({ revisions }) => revisions[0]!.recorded_at)
    expect(times).toEqual([...times].sort())
  })
})

test("a writer that waited records the time at which its turn came", async () => {
  let clock = "2026-03-01T00:00:00.000Z"
  const waiting = createStoredCore(migrated.database, { now: () => new Date(clock) })
  await withDatabase(migrated.url, async elsewhere => {
    const space = await holdSpace(elsewhere)
    const pending = waiting.commit(batch(), PROVIDER)
    await space.waitForWriters(1)
    clock = "2026-03-01T00:00:05.000Z"
    await space.release()
    committed(await pending)
  })
  expect((await core.snapshot()).heads.map(({ recorded_at }) => recorded_at)).toEqual([clock])
})

describe("a commit whose answer is lost", () => {
  async function through<T>(
    work: (remote: CognitiveCore, proxy: Awaited<ReturnType<typeof startProxy>>) => Promise<T>,
    callLimitMs?: number,
  ) {
    const proxy = await startProxy(migrated.url)
    try {
      return await withDatabase(proxy.url, database => work(createStoredCore(database), proxy), callLimitMs)
    } finally {
      proxy.stop()
    }
  }
  const UNCERTAIN = {
    status: MutationStatus.Unavailable,
    reason: "The commit answer was lost. The write may have happened.",
  } as const

  test.each([
    ["after it happened", Cut.Answer, true],
    ["before it happened", Cut.Request, false],
  ])("is unavailable %s, and an identical retry gives the one original commit", async (_, cut, happened) => {
    const retried = await through(async (remote, proxy) => {
      proxy.break(cut, COMMIT)
      expect(await remote.commit(batch(), PROVIDER)).toEqual(UNCERTAIN)
      proxy.repair()
      const found = await remote.findCommit("op-1")
      expect(found.status).toBe(happened ? ReadStatus.Ok : ReadStatus.NotFound)
      const retry = committed(await remote.commit(batch(), PROVIDER))
      if (happened) expect(found).toEqual(ok(retry))
      return retry
    })
    expect(await core.findCommit("op-1")).toEqual(ok(retried))
    expect((await core.read({ after: 0, limit: 10 })).map(({ commit }) => commit)).toEqual([retried])
  }, LOST_CONNECTION_TIMEOUT_MS)

  // PostgreSQL never hears of the commit or of the closed connection, so the transaction holds the counter lock.
  test("is unavailable when the network goes silent, and the lock does not outlive the limit", async () => {
    const retried = await through(async (remote, proxy) => {
      proxy.break(Cut.Silence, COMMIT)
      expect(await remote.commit(batch(), PROVIDER)).toEqual({
        status: MutationStatus.Unavailable,
        reason: "The database did not answer in time. A write may have happened.",
      })
      const sources = [prepared("S-2", "visibility: public\n")]
      const healthy = batch({ operation_id: "healthy", sources, mutations: [create({ basis: citing("S-2") })] })
      expect(committed(await core.commit(healthy, PROVIDER)).watermark).toBe(1)
      proxy.repair()
      return committed(await remote.commit(batch(), PROVIDER))
    }, 1_000)
    expect((await core.read({ after: 1, limit: 10 })).map(({ commit }) => commit)).toEqual([retried])
  }, LOST_CONNECTION_TIMEOUT_MS)

  test("is recovered even after another writer retired what it created", async () => {
    const target = await inferred()
    const edit = dreaming("edit", ...correcting(target, "Narrower"))
    await through(async (remote, proxy) => {
      proxy.break(Cut.Answer, COMMIT)
      expect(await remote.commit(edit, DREAM)).toEqual(UNCERTAIN)
    })
    const found = await core.findCommit("edit")
    if (found.status !== ReadStatus.Ok) throw new Error(found.status)
    const created = found.value.changes[0]!.after
    committed(await core.commit(dreaming("later", { type: "retire", target: created, reason: "Superseded" }), DREAM))
    const recovered = committed(await core.commit(edit, DREAM))
    expect(recovered).toEqual(found.value)
    expect(recovered.changes[1]).toEqual({ before: target, after: { ...target, revision: 2 } })
    expect((await core.snapshot()).watermark).toBe(4)
  }, LOST_CONNECTION_TIMEOUT_MS)
})

describe("failures of the store", () => {
  test("an unreachable database makes a commit unavailable and every read reject", async () => {
    const url = new URL(migrated.url)
    url.port = "1"
    await withDatabase(url.href, async database => {
      const unreachable = createStoredCore(database)
      const result = await unreachable.commit(batch(), PROVIDER)
      expect(result.status).toBe(MutationStatus.Unavailable)
      for (const part of ["postgres://", "beliefloop", "127.0.0.1", "select"]) expect(JSON.stringify(result)).not.toContain(part)
      const reads = [
        () => unreachable.findCommit("op-1"),
        () => unreachable.get({ belief_id: "B-1", revision: 1 }),
        () => unreachable.readSource({ source_id: "S-1" }),
        () => unreachable.read({ after: 0, limit: 1 }),
        () => unreachable.snapshot(),
      ]
      for (const read of reads) await expect(read()).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
    })
  })

  test("a cancelled statement makes a commit unavailable, and the retry succeeds", async () => {
    await migrated.database.db.execute(sql`
      create function cancel() returns trigger language plpgsql as $$
      begin raise exception 'cancelled' using errcode = 'query_canceled'; end $$`)
    await migrated.database.db.execute(sql`create trigger cancel before insert on commits for each row execute function cancel()`)
    try {
      expect(await core.commit(batch(), PROVIDER)).toEqual({
        status: MutationStatus.Unavailable,
        reason: "PostgreSQL reported SQLSTATE 57014",
      })
    } finally {
      await migrated.database.db.execute(sql`drop function cancel cascade`)
    }
    committed(await core.commit(batch(), PROVIDER))
  })

  test("a correction that fails in its last step leaves neither the new Belief nor the retirement", async () => {
    const target = await inferred()
    const before = await contents()
    await migrated.database.db.execute(sql`
      create function refuse() returns trigger language plpgsql as $$
      begin raise exception 'cancelled' using errcode = 'query_canceled'; end $$`)
    // The heads move after both revisions were inserted, and the retired one last.
    await migrated.database.db.execute(sql`create trigger refuse before update on belief_heads for each row execute function refuse()`)
    const correction = dreaming("correct", ...correcting(target, "Narrower"))
    try {
      expect((await core.commit(correction, DREAM)).status).toBe(MutationStatus.Unavailable)
    } finally {
      await migrated.database.db.execute(sql`drop function refuse cascade`)
    }
    expect(await contents()).toEqual(before)
    const { changes } = committed(await core.commit(correction, DREAM))
    expect(changes.map(change => change.before)).toEqual([null, target])
    expect(await core.get(target)).toMatchObject({ value: { belief: { state: "active" }, head: changes[1]!.after } })
  })

  // A caller that saw `unavailable` here would retry for nothing.
  test("a defect rejects instead of looking like an outage, and says nothing about the content", async () => {
    const secret = batch({ mutations: [create({ claim: SECRET }), create({ claim: SECRET })] })
    const before = await contents()
    const colliding = createStoredCore(migrated.database, { createBeliefId: () => "B-1" })
    const broken = createStoredCore(migrated.database, {
      now: () => {
        throw new TypeError("broken clock")
      },
    })
    const collision = await colliding.commit(secret, PROVIDER).catch(error => error)
    expect(collision).toBeInstanceOf(OperationError)
    expect(collision.toFailure()).toMatchObject({ code: OperationErrorCode.InvalidInput, retryable: false })
    expect(Bun.inspect(collision)).not.toContain(SECRET)
    await expect(broken.commit(secret, PROVIDER)).rejects.toBeInstanceOf(TypeError)
    expect(await contents()).toEqual(before)

    await migrated.database.db.execute(sql`alter table belief_heads rename to mislaid`)
    const misconfigured = await core.commit(secret, PROVIDER).catch(error => error)
    await migrated.database.db.execute(sql`alter table mislaid rename to belief_heads`)
    expect(misconfigured.toFailure()).toMatchObject({ code: OperationErrorCode.Misconfigured, retryable: false })
    expect(Bun.inspect(misconfigured)).not.toContain(SECRET)
    expect(await contents()).toEqual(before)
  })
})

describe("a refused batch", () => {
  const sources = [prepared("S-2", "two\n"), prepared("S-3", "three\n")]

  async function refusal(overrides: Partial<MutationBatch>, caller = PROVIDER): Promise<MutationResult> {
    const before = await contents()
    const result = await core.commit(batch({ operation_id: "op-bad", ...caller, ...overrides }), caller)
    expect(await contents()).toEqual(before)
    expect(MutationResult.parse(result)).toEqual(result)
    return result
  }

  test("leaves nothing behind when one draft of several sources is bad", async () => {
    await core.commit(batch(), PROVIDER)
    const bad = create({ basis: { ...citing("S-3", "S-404"), premise_refs: [{ belief_id: "B-404", revision: 1 }] } })
    const basis = ["mutations", 1, "draft", "basis"]
    expect(await refusal({ sources, mutations: [create({ basis: citing("S-2") }), bad] })).toEqual({
      status: MutationStatus.Invalid,
      issues: [
        { path: [...basis, "source_refs", 1], message: "does not exist" },
        { path: [...basis, "premise_refs", 0], message: "does not exist" },
      ],
    })
    expect(await core.readSource({ source_id: "S-2" })).toEqual(NOT_FOUND)
  })

  test("names each snapshot ID that is taken and each hash that is wrong", async () => {
    await core.commit(batch(), PROVIDER)
    const wrong = { ...prepared("S-2", "two"), bytes: new Uint8Array([1]) }
    const mutations = [create({ basis: citing("S-1", "S-2") })]
    expect(await refusal({ sources: [prepared("S-1", "one"), wrong], mutations })).toEqual({
      status: MutationStatus.Invalid,
      issues: [
        { path: ["sources", 0, "source", "id"], message: "names a capture that already exists" },
        { path: ["sources", 1, "source", "content_hash"], message: "does not match the bytes" },
      ],
    })
  })

  test("checks the lines of a stored and of a new capture", async () => {
    await core.commit(batch(), PROVIDER)
    const source_refs = ["S-1", "S-2"].flatMap(source_id => ["L1", "L2"].map(locator => ({ source_id, locator })))
    const result = await refusal({ sources: [sources[0]!], mutations: [create({ basis: { ...draft().basis, source_refs } })] })
    const path = ["mutations", 0, "draft", "basis", "source_refs"]
    const message = "names lines that the capture does not have"
    expect(result).toEqual({
      status: MutationStatus.Invalid,
      issues: [
        { path: [...path, 1], message },
        { path: [...path, 3], message },
      ],
    })
  })

  test("reports every conflict of a batch", async () => {
    const target = await inferred()
    committed(await core.commit(dreaming("op-3", create({ kind: "inferred" })), DREAM))
    const other = (await core.snapshot()).heads.at(-1)!
    const targets = [target, { belief_id: other.id, revision: 1 }]
    committed(await core.commit(dreaming("op-4", ...targets.map((ref): Mutation => ({ type: "retire", target: ref, reason: "Superseded" }))), DREAM))
    const mutations = targets.map((ref): Mutation => ({ type: "retire", target: ref, reason: "Old" }))
    expect(await refusal({ sources: undefined, mutations }, DREAM)).toEqual({
      status: MutationStatus.Conflict,
      conflicts: targets.map(ref => ({ target: ref, head: { ...ref, revision: 2 } })),
    })
  })

  test("says which part does not satisfy the contract", async () => {
    const result = await refusal({ sources: undefined, mutations: [create({ claim: "a\u0000" })] })
    expect(result).toMatchObject({ status: MutationStatus.Invalid, issues: [{ path: ["mutations", 0, "draft", "claim"] }] })
    for (const nothing of [null, undefined, "batch", []]) {
      expect((await core.commit(nothing as never, PROVIDER)).status).toBe(MutationStatus.Invalid)
    }
  })
})

test("records the clock once per commit, and IDs that do not repeat", async () => {
  const clock = createStoredCore(migrated.database, { now: () => new Date("2026-03-01T00:00:00.042Z") })
  await clock.commit(batch({ mutations: [create(), create()] }), PROVIDER)
  const { heads } = await core.snapshot()
  expect(heads.map(({ recorded_at }) => recorded_at)).toEqual(["2026-03-01T00:00:00.042Z", "2026-03-01T00:00:00.042Z"])
  expect(new Set(heads.map(({ id }) => id)).size).toBe(2)
})

test("keeps a fingerprint of the request and not its content", async () => {
  await core.commit(batch(), PROVIDER)
  const { log } = createCanonicalStores(migrated.database)
  // A new value here means that a retry no longer recognises an operation that an earlier version committed. The state
  // word is part of the request. How a request from before version 0.6 is recognised is tested on a legacy database.
  expect(await log.findOperation("op-1")).toMatchObject({ value: { requestFingerprint: "sha256:4354443485c9c695d0f15a08bc8760f1db8c3364dd5275af8b1a562eda670a59" } })
})

test.each([-1, 1.5, Number.NaN])("refuses to read %d bytes instead of returning the wrong ones", async maxBytes => {
  await core.commit(batch(), PROVIDER)
  const read = core.readSource({ source_id: "S-1" }, { maxBytes })
  await expect(read).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
})

test("takes the fields of a reference from a larger record", async () => {
  const ref = committed(await core.commit(batch(), PROVIDER)).changes[0]!.after
  expect(await core.get({ ...ref, note: "extra" } as BeliefRef)).toMatchObject({ value: { head: ref } })
})

test("cuts a large capture and says so, with and without a locator", async () => {
  const line = `${"x".repeat(1023)}\n`
  const large = prepared("S-1", line.repeat(8 * 1024))
  committed(await core.commit(batch({ sources: [large] }), PROVIDER))
  for (const locator of [undefined, "L2-L8192"]) {
    const read = await core.readSource({ source_id: "S-1", locator }, { maxBytes: 10 })
    expect(read).toMatchObject({ value: { bytes: new TextEncoder().encode("x".repeat(10)), complete: false } })
  }
  const last = await core.readSource({ source_id: "S-1", locator: "L8192" }, { maxBytes: 1023 })
  expect(last).toMatchObject({ value: { complete: true } })
})
