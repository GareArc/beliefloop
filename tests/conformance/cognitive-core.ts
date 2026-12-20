import { describe, expect, test } from "bun:test"
import {
  ActorKind,
  beliefKey,
  type BeliefRef,
  type CanonicalReader,
  type CommitFeed,
  type LifecycleManager,
  type MutationBatch,
  type MutationResult,
  MutationStatus,
  ReadStatus,
} from "../../contracts"
import { authorization, batch, draft, LABEL, prepared } from "../contract/examples"

export type CognitiveCore = LifecycleManager & CanonicalReader & CommitFeed

const PROVIDER = authorization(ActorKind.Provider)
const INVESTIGATOR = authorization(ActorKind.Investigator)
const DREAM = authorization(ActorKind.Dream)
const DREAM_WRITE = { actor: DREAM.actor, sources: undefined } satisfies Partial<MutationBatch>

// The stateful half of the M1 contract: what a schema cannot decide from one message alone.
// Run it against every implementation. It does not cover locks, rollback or durability.
export function describeCognitiveCore(name: string, createCore: () => Promise<CognitiveCore>): void {
  const committed = (result: MutationResult) => {
    if (result.status !== MutationStatus.Committed) throw new Error(`Not committed: ${JSON.stringify(result)}`)
    return result.commit
  }

  async function admitted(): Promise<{ core: CognitiveCore; ref: BeliefRef }> {
    const core = await createCore()
    const commit = committed(await core.commit(batch(), PROVIDER))
    return { core, ref: commit.changes[0]!.after }
  }

  async function expectUntouched(core: CognitiveCore, watermark: number): Promise<void> {
    expect((await core.snapshot("demo")).watermark).toBe(watermark)
  }

  describe(`${name}: admission`, () => {
    test("stores the exact bytes and a first revision together", async () => {
      const core = await createCore()
      const bytes = new Uint8Array([0, 255, 10, 7])
      const { source } = prepared("S-1", "")
      const image = { ...source, media_type: "image/png", content_hash: `sha256:${await digest(bytes)}` }
      const commit = committed(await core.commit(batch({ sources: [{ source: image, bytes }] }), PROVIDER))

      expect(commit).toMatchObject({ watermark: 1, changes: [{ before: null, after: { revision: 1 } }] })
      const read = await core.readSource({ source_id: "S-1" }, PROVIDER)
      expect(read).toMatchObject({ status: ReadStatus.Ok, value: { source: image, complete: true } })
      expect(read.status === ReadStatus.Ok && [...read.value.bytes]).toEqual([...bytes])
    })

    test.each<[string, Partial<MutationBatch>]>([
      ["a source that does not exist", { sources: undefined }],
      ["bytes that do not match the hash", { sources: [{ ...prepared("S-1", "a"), bytes: new Uint8Array([1]) }] }],
      [
        "a locator outside the capture",
        {
          mutations: [
            { type: "create", draft: draft({ basis: { ...draft().basis, source_refs: [{ source_id: "S-1", locator: "L9" }] } }) },
          ],
        },
      ],
      [
        "a premise that does not exist",
        {
          mutations: [
            { type: "create", draft: draft({ basis: { ...draft().basis, premise_refs: [{ belief_id: "B-404", revision: 1 }] } }) },
          ],
        },
      ],
    ])("rejects %s and keeps nothing", async (_, overrides) => {
      const core = await createCore()
      const good = { type: "create" as const, draft: draft() }
      const bad = batch(overrides)
      const result = await core.commit({ ...bad, mutations: [good, ...bad.mutations] }, PROVIDER)

      expect(result.status).toBe(MutationStatus.Invalid)
      await expectUntouched(core, 0)
      expect((await core.readSource({ source_id: "S-1" }, PROVIDER)).status).toBe(ReadStatus.NotFound)
      expect(await core.findCommit("op-1", PROVIDER)).toBeNull()
    })

    test("keeps successive captures of one location apart, even with equal bytes", async () => {
      const { core } = await admitted()
      const { source, bytes } = batch().sources![0]!
      const later = { ...source, id: "S-2", captured_at: "2026-01-06T09:00:00.000Z" }
      const basis = { ...draft().basis, source_refs: [{ source_id: "S-2" }] }
      const mutations = [{ type: "create" as const, draft: draft({ basis }) }]
      committed(
        await core.commit(batch({ operation_id: "op-2", sources: [{ source: later, bytes }], mutations }), PROVIDER),
      )
      for (const expected of [source, later]) {
        expect(await core.readSource({ source_id: expected.id }, PROVIDER)).toMatchObject({ value: { source: expected } })
      }
    })

    test("rejects a snapshot ID that is already stored", async () => {
      const { core } = await admitted()
      const result = await core.commit(batch({ operation_id: "op-2" }), PROVIDER)
      expect(result.status).toBe(MutationStatus.Invalid)
      await expectUntouched(core, 1)
    })
  })

  describe(`${name}: idempotency`, () => {
    test("returns the original commit for an identical retry", async () => {
      const core = await createCore()
      const first = await core.commit(batch(), PROVIDER)
      expect(await core.commit(batch(), PROVIDER)).toEqual(first)
      expect(await core.findCommit("op-1", PROVIDER)).toEqual(committed(first))
      await expectUntouched(core, 1)
    })

    test("still returns the original commit after its target has moved on", async () => {
      const { core, ref } = await admitted()
      const revise = (revision: number) => ({ type: "revise" as const, target: { ...ref, revision }, draft: draft() })
      const first = batch({ ...DREAM_WRITE, operation_id: "op-2", mutations: [revise(1)] })
      const original = await core.commit(first, DREAM)
      committed(await core.commit(batch({ ...DREAM_WRITE, operation_id: "op-3", mutations: [revise(2)] }), DREAM))
      expect(await core.commit(first, DREAM)).toEqual(original)
      await expectUntouched(core, 3)
    })

    test.each<[string, Partial<MutationBatch>]>([
      ["a different draft", { mutations: [{ type: "create", draft: draft({ claim: "Something else" }) }] }],
      ["different bytes", { sources: [prepared("S-1", "visibility: restricted\n")] }],
    ])("rejects %s under a used operation ID", async (_, overrides) => {
      const { core } = await admitted()
      expect(await core.commit(batch(overrides), PROVIDER)).toEqual({
        status: MutationStatus.IdempotencyMismatch,
        operation_id: "op-1",
      })
      await expectUntouched(core, 1)
    })
  })

  describe(`${name}: revisions`, () => {
    test("returns changes in the order of the mutations, and publishes them in that order", async () => {
      const { core, ref } = await admitted()
      const infer = (claim: string) => {
        const basis = { source_refs: [], premise_refs: [ref], reason: "Read first" }
        return { type: "create" as const, draft: draft({ kind: "inferred", claim, basis }) }
      }
      const revise = { type: "revise" as const, target: ref, draft: draft({ claim: "second" }) }
      const mutations = [infer("first"), revise, infer("third")]
      const commit = committed(await core.commit(batch({ ...DREAM_WRITE, operation_id: "op-2", mutations }), DREAM))

      expect(commit.changes.map(change => change.before)).toEqual([null, ref, null])
      const claims = await Promise.all(commit.changes.map(change => core.get(change.after, DREAM)))
      expect(claims).toMatchObject(["first", "second", "third"].map(claim => ({ value: { belief: { claim } } })))
      const [entry] = await core.read({ workspaceId: "demo", after: 1, limit: 1 })
      expect(entry?.revisions.map(({ belief }) => belief.claim)).toEqual(["first", "second", "third"])
    })

    test("revises, then still returns the original revision and reports the head", async () => {
      const { core, ref } = await admitted()
      const claim = "Publications are restricted unless the caller chooses otherwise"
      const revise = { type: "revise" as const, target: ref, draft: draft({ claim }) }
      const commit = committed(await core.commit(batch({ ...DREAM_WRITE, operation_id: "op-2", mutations: [revise] }), DREAM))
      const head = { ...ref, revision: 2 }
      expect(commit).toMatchObject({ watermark: 2, changes: [{ before: ref, after: head }] })

      expect(await core.get(ref, DREAM)).toMatchObject({ value: { belief: { revision: 1, claim: draft().claim }, head } })
      expect(await core.get(head, DREAM)).toMatchObject({ value: { belief: { revision: 2, claim }, head } })
    })

    test("retires with the prior claim, basis and a reason", async () => {
      const { core, ref } = await admitted()
      const retire = { type: "retire" as const, target: ref, reason: "Superseded" }
      committed(await core.commit(batch({ ...DREAM_WRITE, operation_id: "op-2", mutations: [retire] }), DREAM))
      expect(await core.get({ ...ref, revision: 2 }, DREAM)).toMatchObject({
        value: { belief: { ...draft(), state: "retired", retirement_reason: "Superseded" } },
      })
    })

    test("reports the current head on conflict and applies nothing from the batch", async () => {
      const { core, ref } = await admitted()
      const revise = { type: "revise" as const, target: ref, draft: draft({ confidence: "low" }) }
      committed(await core.commit(batch({ ...DREAM_WRITE, operation_id: "op-2", mutations: [revise] }), DREAM))

      const create = { type: "create" as const, draft: draft({ subject: "Unrelated" }) }
      const late = batch({ ...DREAM_WRITE, operation_id: "op-3", mutations: [create, revise] })
      expect(await core.commit(late, DREAM)).toEqual({
        status: MutationStatus.Conflict,
        conflicts: [{ target: ref, head: { ...ref, revision: 2 } }],
      })
      await expectUntouched(core, 2)
    })

    test("accepts a historical premise after its Belief has moved on", async () => {
      const { core, ref } = await admitted()
      const revise = { type: "revise" as const, target: ref, draft: draft({ confidence: "low" }) }
      committed(await core.commit(batch({ ...DREAM_WRITE, operation_id: "op-2", mutations: [revise] }), DREAM))

      const basis = { source_refs: [], premise_refs: [ref], reason: "It was read before the revision" }
      const infer = { type: "create" as const, draft: draft({ kind: "inferred", state: "open", basis }) }
      const inference = batch({ operation_id: "op-3", actor: INVESTIGATOR.actor, sources: undefined, mutations: [infer] })
      expect((await core.commit(inference, INVESTIGATOR)).status).toBe(MutationStatus.Committed)
    })

    test("rejects a changed kind, an unknown target and a second retirement", async () => {
      const { core, ref } = await admitted()
      const attempt = (operation_id: string, mutation: MutationBatch["mutations"][number]) =>
        core.commit(batch({ ...DREAM_WRITE, operation_id, mutations: [mutation] }), DREAM)

      const changedKind = { type: "revise" as const, target: ref, draft: draft({ kind: "asserted" }) }
      expect((await attempt("op-2", changedKind)).status).toBe(MutationStatus.Invalid)
      const unknown = { type: "retire" as const, target: { belief_id: "B-404", revision: 1 }, reason: "Gone" }
      expect((await attempt("op-3", unknown)).status).toBe(MutationStatus.Invalid)

      committed(await attempt("op-4", { type: "retire", target: ref, reason: "Superseded" }))
      const again = { type: "retire" as const, target: { ...ref, revision: 2 }, reason: "Again" }
      expect((await attempt("op-5", again)).status).toBe(MutationStatus.Invalid)
    })
  })

  describe(`${name}: authorization`, () => {
    test.each<[string, Partial<MutationBatch>, typeof PROVIDER]>([
      ["a batch that names another actor", { actor: DREAM.actor }, PROVIDER],
      ["captures attached by a role other than a Provider", { actor: DREAM.actor }, DREAM],
      ["a capture under a label that was not granted", {}, authorization("provider", { accessLabels: ["other-team"] })],
    ])("forbids %s", async (_, overrides, caller) => {
      const core = await createCore()
      expect((await core.commit(batch(overrides), caller)).status).toBe(MutationStatus.Forbidden)
      await expectUntouched(core, 0)
    })

    test.each([
      ["an observation created by the Investigator", INVESTIGATOR],
      ["a direct write by a person", authorization(ActorKind.Human)],
      ["a Belief drawn from a stored source the caller cannot read", { ...PROVIDER, accessLabels: ["other-team"] }],
    ])("forbids %s", async (_, caller) => {
      const { core } = await admitted()
      const write = batch({ operation_id: "op-2", actor: caller.actor, sources: undefined })
      expect((await core.commit(write, caller)).status).toBe(MutationStatus.Forbidden)
      await expectUntouched(core, 1)
    })

    test.each<["revise" | "retire"]>([["revise"], ["retire"]])("forbids a %s of a Belief the caller cannot read", async type => {
      const { core, ref } = await admitted()
      const caller = { ...DREAM, accessLabels: ["other-team"] }
      const basis = { source_refs: [{ source_id: "S-2" }], premise_refs: [], reason: "Read elsewhere" }
      const other = batch({
        operation_id: "op-2",
        sources: [prepared("S-2", "theirs", { access_labels: ["other-team"] })],
        mutations: [{ type: "create", draft: draft({ basis }) }],
      })
      committed(await core.commit(other, { ...PROVIDER, accessLabels: ["other-team"] }))

      const mutation =
        type === "retire" ? { type, target: ref, reason: "Outdated" } : { type, target: ref, draft: draft({ basis }) }
      const edit = batch({ ...DREAM_WRITE, operation_id: "op-3", mutations: [mutation] })
      expect((await core.commit(edit, caller)).status).toBe(MutationStatus.Forbidden)
      await expectUntouched(core, 2)
    })

    test("forbids a Provider edit", async () => {
      const { core, ref } = await admitted()
      const mutations = [{ type: "retire" as const, target: ref, reason: "Outdated" }]
      const edit = batch({ operation_id: "op-2", sources: undefined, mutations })
      expect((await core.commit(edit, PROVIDER)).status).toBe(MutationStatus.Forbidden)
    })

    test("carries a source's label through every Belief that rests on it", async () => {
      const core = await createCore()
      const both = authorization(ActorKind.Investigator, { accessLabels: [LABEL, "other-team"] })
      const everyLabel = { ...PROVIDER, accessLabels: both.accessLabels }
      const open = committed(await core.commit(batch(), PROVIDER)).changes[0]!.after
      const secret = batch({
        operation_id: "op-2",
        sources: [prepared("S-2", "secret", { access_labels: ["other-team"] })],
        mutations: [
          { type: "create", draft: draft({ basis: { source_refs: [{ source_id: "S-2" }], premise_refs: [], reason: "Read" } }) },
        ],
      })
      const restricted = committed(await core.commit(secret, everyLabel)).changes[0]!.after
      const basis = { source_refs: [], premise_refs: [open, restricted], reason: "Both were read" }
      const infer = batch({
        operation_id: "op-3",
        actor: both.actor,
        sources: undefined,
        mutations: [{ type: "create", draft: draft({ kind: "inferred", basis }) }],
      })

      expect((await core.commit(infer, INVESTIGATOR)).status).toBe(MutationStatus.Forbidden)
      const inferred = committed(await core.commit(infer, both)).changes[0]!.after
      expect(await core.get(inferred, both)).toMatchObject({ value: { access_labels: [LABEL, "other-team"] } })
      expect((await core.get(inferred, INVESTIGATOR)).status).toBe(ReadStatus.Forbidden)
      expect((await core.readSource({ source_id: "S-2" }, INVESTIGATOR)).status).toBe(ReadStatus.Forbidden)

      const retire = { type: "retire" as const, target: inferred, reason: "Explained" }
      const cleanup = { ...DREAM_WRITE, operation_id: "op-4", mutations: [retire] }
      committed(await core.commit(batch(cleanup), { ...DREAM, accessLabels: both.accessLabels }))
      expect((await core.get({ ...inferred, revision: 2 }, INVESTIGATOR)).status).toBe(ReadStatus.Forbidden)
    })

    test("keeps workspaces apart", async () => {
      const { core, ref } = await admitted()
      const elsewhere = authorization(ActorKind.Investigator, { workspaceId: "other" })
      expect((await core.get(ref, elsewhere)).status).toBe(ReadStatus.NotFound)
      expect(await core.findCommit("op-1", elsewhere)).toBeNull()
      expect((await core.snapshot("other")).watermark).toBe(0)
    })
  })

  describe(`${name}: reads and feed`, () => {
    test("returns the located lines, and says when it cut them", async () => {
      const core = await createCore()
      committed(await core.commit(batch({ sources: [prepared("S-1", "one\ntwo\nthree\n")] }), PROVIDER))
      const text = async (locator: string, maxBytes?: number) => {
        const read = await core.readSource({ source_id: "S-1", locator }, PROVIDER, { maxBytes })
        if (read.status !== ReadStatus.Ok) return read.status
        return [new TextDecoder().decode(read.value.bytes), read.value.complete]
      }
      expect(await text("L2-L3")).toEqual(["two\nthree", true])
      expect(await text("L2-L3", 5)).toEqual(["two\nt", false])
      expect(await text("L4")).toBe(ReadStatus.NotFound)
    })

    test("returns located bytes unchanged when they are not UTF-8", async () => {
      const core = await createCore()
      const bytes = new Uint8Array([97, 10, 0xe9, 13, 10, 98])
      const { source } = prepared("S-1", "")
      const latin = { ...source, media_type: "text/plain;charset=latin1", content_hash: `sha256:${await digest(bytes)}` }
      committed(await core.commit(batch({ sources: [{ source: latin, bytes }] }), PROVIDER))
      const read = await core.readSource({ source_id: "S-1", locator: "L2" }, PROVIDER)
      expect(read.status === ReadStatus.Ok && [...read.value.bytes]).toEqual([0xe9, 13])
    })

    test("replays commits in order with their content, and snapshots every head", async () => {
      const { core, ref } = await admitted()
      const retire = { type: "retire" as const, target: ref, reason: "Superseded" }
      committed(await core.commit(batch({ ...DREAM_WRITE, operation_id: "op-2", mutations: [retire] }), DREAM))

      const entries = await core.read({ workspaceId: "demo", after: 0, limit: 10 })
      expect(entries.map(entry => entry.commit.watermark)).toEqual([1, 2])
      for (const { commit, revisions } of entries) {
        const contents = revisions.map(({ belief }) => beliefKey({ belief_id: belief.id, revision: belief.revision }))
        expect(contents).toEqual(commit.changes.map(change => beliefKey(change.after)))
      }
      expect(await core.read({ workspaceId: "demo", after: 1, limit: 10 })).toEqual(entries.slice(1))
      expect(await core.read({ workspaceId: "demo", after: 0, limit: 1 })).toEqual(entries.slice(0, 1))

      const snapshot = await core.snapshot("demo")
      expect(snapshot.watermark).toBe(2)
      expect(snapshot.heads.map(({ belief }) => [belief.revision, belief.state])).toEqual([[2, "retired"]])
    })
  })
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex")
}
