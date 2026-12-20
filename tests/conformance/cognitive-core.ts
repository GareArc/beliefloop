import { describe, expect, test } from "bun:test"
import {
  ActorKind,
  type BeliefDraft,
  beliefKey,
  BeliefKind,
  type BeliefRef,
  type CanonicalReader,
  type CommitFeed,
  type LifecycleManager,
  type Mutation,
  type MutationBatch,
  type MutationResult,
  MutationStatus,
  ReadStatus,
} from "../../contracts"
import { as, batch, draft, prepared } from "../contract/examples"

// Written out by hand, so that a change to the permission table in the contract has to be made twice.
const ALLOWED: Record<ActorKind, string[]> = {
  provider: ["create observed open", "create observed held", "create asserted open", "create asserted held"],
  investigator: ["create inferred open", "create inferred held"],
  skeptic: ["create inferred open"],
  dream: [
    "create inferred open",
    "create inferred held",
    "revise inferred",
    "retire observed",
    "retire asserted",
    "retire inferred",
  ],
  distiller: [],
  human: [],
  agent: [],
}
const statusOf = (actor: ActorKind, action: string) =>
  ALLOWED[actor].includes(action) ? MutationStatus.Committed : MutationStatus.Forbidden
const EVERY_ROLE_AND_KIND = Object.values(ActorKind).flatMap(actor =>
  Object.values(BeliefKind).map(kind => ({ actor, kind })),
)
const EVERY_CREATE = EVERY_ROLE_AND_KIND.flatMap(({ actor, kind }) =>
  (["open", "held"] as const).map(state => ({ actor, kind, state, status: statusOf(actor, `create ${kind} ${state}`) })),
)
const EVERY_EDIT = EVERY_ROLE_AND_KIND.flatMap(({ actor, kind }) =>
  (["revise", "retire"] as const).map(type => ({ actor, kind, type, status: statusOf(actor, `${type} ${kind}`) })),
)

export type CognitiveCore = LifecycleManager & CanonicalReader & CommitFeed

const PROVIDER = as(ActorKind.Provider)
const INVESTIGATOR = as(ActorKind.Investigator)
const DREAM = as(ActorKind.Dream)

const create = (overrides: Partial<BeliefDraft> = {}): Mutation => ({ type: "create", draft: draft(overrides) })
const citing = (...source_ids: string[]) => ({
  source_refs: source_ids.map(source_id => ({ source_id })),
  premise_refs: [],
  reason: "Read in each capture",
})

// The stateful half of the M1 contract: what a schema cannot decide from one message alone.
// Run it against every implementation. It does not cover locks, rollback or durability.
export function describeCognitiveCore(name: string, createCore: () => Promise<CognitiveCore>): void {
  const committed = (result: MutationResult) => {
    if (result.status !== MutationStatus.Committed) throw new Error(`Not committed: ${JSON.stringify(result)}`)
    return result.commit
  }

  // A batch without captures, as every role except a Provider sends it.
  const submit = (core: CognitiveCore, caller: typeof DREAM, operation_id: string, ...mutations: Mutation[]) =>
    core.commit(batch({ ...caller, operation_id, sources: undefined, mutations }), caller)

  async function admitted(): Promise<{ core: CognitiveCore; ref: BeliefRef }> {
    const core = await createCore()
    return { core, ref: committed(await core.commit(batch(), PROVIDER)).changes[0]!.after }
  }

  // One Belief of each kind, resting on one capture. The two inferences are equivalent.
  async function everyKind() {
    const core = await createCore()
    const admission = batch({ mutations: [create(), create({ kind: "asserted" })] })
    const facts = committed(await core.commit(admission, PROVIDER)).changes
    const basis = { source_refs: [], premise_refs: [facts[0]!.after], reason: "Follows from the observation" }
    const infer = create({ kind: "inferred", state: "open", basis })
    const inferences = committed(await submit(core, INVESTIGATOR, "op-infer", infer, infer)).changes
    const [observed, asserted, inferred, duplicate] = [...facts, ...inferences].map(change => change.after)
    return { core, observed: observed!, asserted: asserted!, inferred: inferred!, duplicate: duplicate! }
  }

  const expectUntouched = async (core: CognitiveCore, watermark: number) =>
    expect((await core.snapshot()).watermark).toBe(watermark)

  const read = async (core: CognitiveCore, ref: BeliefRef) => {
    const found = await core.get(ref)
    if (found.status !== ReadStatus.Ok) throw new Error(found.status)
    return found.value
  }

  const draftOf = async (core: CognitiveCore, ref: BeliefRef): Promise<BeliefDraft> => {
    const { id, revision, recorded_at, ...before } = (await read(core, ref)).belief
    return before as BeliefDraft
  }

  describe(`${name}: admission`, () => {
    test("stores the exact bytes and a first revision together", async () => {
      const core = await createCore()
      const bytes = new Uint8Array([0, 255, 10, 7])
      const { source } = prepared("S-1", "")
      const image = { ...source, media_type: "image/png", content_hash: `sha256:${await digest(bytes)}` }
      const commit = committed(await core.commit(batch({ sources: [{ source: image, bytes }] }), PROVIDER))

      expect(commit).toMatchObject({ watermark: 1, changes: [{ before: null, after: { revision: 1 } }] })
      const stored = await core.readSource({ source_id: "S-1" })
      expect(stored).toMatchObject({ status: ReadStatus.Ok, value: { source: image, complete: true } })
      expect(stored.status === ReadStatus.Ok && [...stored.value.bytes]).toEqual([...bytes])
    })

    test.each<[string, Partial<MutationBatch>]>([
      ["a source that does not exist", { sources: undefined }],
      ["bytes that do not match the hash", { sources: [{ ...prepared("S-1", "a"), bytes: new Uint8Array([1]) }] }],
      [
        "a locator outside the capture",
        { mutations: [create({ basis: { ...draft().basis, source_refs: [{ source_id: "S-1", locator: "L9" }] } })] },
      ],
      [
        "a premise that does not exist",
        { mutations: [create({ basis: { ...draft().basis, premise_refs: [{ belief_id: "B-404", revision: 1 }] } })] },
      ],
    ])("rejects %s and keeps nothing", async (_, overrides) => {
      const core = await createCore()
      const bad = batch(overrides)
      const result = await core.commit({ ...bad, mutations: [create(), ...bad.mutations] }, PROVIDER)

      expect(result.status).toBe(MutationStatus.Invalid)
      await expectUntouched(core, 0)
      expect(await core.readSource({ source_id: "S-1" })).toEqual({ status: ReadStatus.NotFound })
      expect(await core.findCommit("op-1")).toEqual({ status: ReadStatus.NotFound })
    })

    test("keeps successive captures of one location apart, even with equal bytes", async () => {
      const { core } = await admitted()
      const { source, bytes } = batch().sources![0]!
      const later = { ...source, id: "S-2", captured_at: "2026-01-06T09:00:00.000Z" }
      const mutations = [create({ basis: citing("S-2") })]
      committed(await core.commit(batch({ operation_id: "op-2", sources: [{ source: later, bytes }], mutations }), PROVIDER))
      for (const expected of [source, later]) {
        expect(await core.readSource({ source_id: expected.id })).toMatchObject({ value: { source: expected } })
      }
    })

    test("rejects a snapshot ID that is already stored", async () => {
      const { core } = await admitted()
      expect((await core.commit(batch({ operation_id: "op-2" }), PROVIDER)).status).toBe(MutationStatus.Invalid)
      await expectUntouched(core, 1)
    })
  })

  describe(`${name}: idempotency`, () => {
    test("returns the original commit for an identical retry", async () => {
      const core = await createCore()
      const first = await core.commit(batch({ causes: ["signal-1", "signal-2"] }), PROVIDER)
      expect(committed(first).causes).toEqual(["signal-1", "signal-2"])
      expect(await core.commit(batch({ causes: ["signal-1", "signal-2"] }), PROVIDER)).toEqual(first)
      expect(await core.findCommit("op-1")).toEqual({ status: ReadStatus.Ok, value: committed(first) })
      await expectUntouched(core, 1)
    })

    test("still returns the original commit after its target has moved on", async () => {
      const { core, inferred } = await everyKind()
      const draft = await draftOf(core, inferred)
      const revise = (revision: number): Mutation => ({ type: "revise", target: { ...inferred, revision }, draft })
      const original = await submit(core, DREAM, "op-3", revise(1))
      committed(await submit(core, DREAM, "op-4", revise(2)))
      expect(await submit(core, DREAM, "op-3", revise(1))).toEqual(original)
      await expectUntouched(core, 4)
    })

    test.each<[string, Partial<MutationBatch>]>([
      ["a different draft", { mutations: [create({ claim: "Something else" })] }],
      ["different bytes", { sources: [prepared("S-1", "visibility: restricted\n")] }],
      ["different causes", { causes: ["signal-9"] }],
    ])("rejects %s under a used operation ID", async (_, overrides) => {
      const { core } = await admitted()
      expect(await core.commit(batch(overrides), PROVIDER)).toEqual({
        status: MutationStatus.IdempotencyMismatch,
        operation_id: "op-1",
      })
      await expectUntouched(core, 1)
    })
  })

  describe(`${name}: role matrix`, () => {
    test.each([
      ["another role", DREAM],
      ["another actor of the same role", { actor: { ...PROVIDER.actor, id: "provider-2" } }],
    ])("forbids a batch that claims the Provider's actor from %s", async (_, caller) => {
      const core = await createCore()
      expect((await core.commit(batch(PROVIDER), caller)).status).toBe(MutationStatus.Forbidden)
      await expectUntouched(core, 0)
    })

    test.each(EVERY_CREATE)("$actor creating $kind $state: $status", async ({ actor, kind, state, status }) => {
      const { core } = await admitted()
      expect((await submit(core, as(actor), "op-2", create({ kind, state }))).status).toBe(status)
      await expectUntouched(core, status === MutationStatus.Committed ? 2 : 1)
    })

    test.each(EVERY_EDIT)("$actor $type $kind: $status", async ({ actor, kind, type, status }) => {
      const beliefs = await everyKind()
      const { core, [kind]: target } = beliefs
      const before = await read(core, target)
      const mutation: Mutation =
        type === "retire"
          ? { type, target, reason: "Superseded" }
          : { type, target, draft: { ...(await draftOf(core, target)), confidence: "low" } }
      expect((await submit(core, as(actor), "op-3", mutation)).status).toBe(status)
      if (status === MutationStatus.Forbidden) expect(await read(core, target)).toEqual(before)
    })

    test.each(Object.values(ActorKind).filter(kind => kind !== ActorKind.Provider))("forbids captures from %s", async actor => {
      const { core } = await admitted()
      const mutations = [create({ kind: "inferred", state: "open", basis: citing("S-2") })]
      const write = batch({ ...as(actor), operation_id: "op-2", sources: [prepared("S-2", "new")], mutations })
      expect((await core.commit(write, as(actor))).status).toBe(MutationStatus.Forbidden)
      expect(await core.readSource({ source_id: "S-2" })).toEqual({ status: ReadStatus.NotFound })
    })
  })

  describe(`${name}: revisions`, () => {
    test("returns changes in the order of the mutations, and publishes them in that order", async () => {
      const { core, inferred } = await everyKind()
      const before = await draftOf(core, inferred)
      const infer = (claim: string): Mutation => ({ type: "create", draft: { ...before, claim } })
      const revise: Mutation = { type: "revise", target: inferred, draft: { ...before, confidence: "low" } }
      const commit = committed(await submit(core, DREAM, "op-3", infer("first"), revise, infer("third")))

      expect(commit.changes.map(change => change.before)).toEqual([null, inferred, null])
      const expected = ["first", before.claim, "third"]
      const stored = await Promise.all(commit.changes.map(change => read(core, change.after)))
      expect(stored.map(({ belief }) => belief.claim)).toEqual(expected)
      const [entry] = await core.read({ after: 2, limit: 1 })
      expect(entry?.revisions.map(({ claim }) => claim)).toEqual(expected)
    })

    test("revises an inference, then still returns the original revision and reports the head", async () => {
      const { core, inferred } = await everyKind()
      const before = await draftOf(core, inferred)
      const revise: Mutation = { type: "revise", target: inferred, draft: { ...before, scope: "Narrower" } }
      const head = { ...inferred, revision: 2 }
      expect(committed(await submit(core, DREAM, "op-3", revise)).changes).toEqual([{ before: inferred, after: head }])
      expect(await read(core, inferred)).toMatchObject({ belief: { revision: 1, scope: before.scope }, head })
      expect(await read(core, head)).toMatchObject({ belief: { revision: 2, scope: "Narrower" }, head })
    })

    test("reports the current head on conflict and applies nothing from the batch", async () => {
      const { core, inferred } = await everyKind()
      const draft = await draftOf(core, inferred)
      const revise: Mutation = { type: "revise", target: inferred, draft }
      committed(await submit(core, DREAM, "op-3", revise))
      expect(await submit(core, DREAM, "op-4", { type: "create", draft }, revise)).toEqual({
        status: MutationStatus.Conflict,
        conflicts: [{ target: inferred, head: { ...inferred, revision: 2 } }],
      })
      await expectUntouched(core, 3)
    })

    test("accepts a historical premise after its Belief was retired", async () => {
      const { core, ref } = await admitted()
      committed(await submit(core, DREAM, "op-2", { type: "retire", target: ref, reason: "Superseded" }))
      const basis = { source_refs: [], premise_refs: [ref], reason: "It was read before the retirement" }
      committed(await submit(core, INVESTIGATOR, "op-3", create({ kind: "inferred", basis })))
    })

    test("rejects a changed kind, an unknown target and a second retirement", async () => {
      const { core, observed, inferred } = await everyKind()
      const status = async (id: string, mutation: Mutation) => (await submit(core, DREAM, id, mutation)).status
      const asInference = { ...(await draftOf(core, observed)), kind: BeliefKind.Inferred }
      expect(await status("op-3", { type: "revise", target: observed, draft: asInference })).toBe(MutationStatus.Invalid)
      const unknown = { belief_id: "B-404", revision: 1 }
      expect(await status("op-4", { type: "retire", target: unknown, reason: "Gone" })).toBe(MutationStatus.Invalid)
      expect(await status("op-5", { type: "retire", target: inferred, reason: "Old" })).toBe(MutationStatus.Committed)
      const retired = { ...inferred, revision: 2 }
      expect(await status("op-6", { type: "retire", target: retired, reason: "Again" })).toBe(MutationStatus.Invalid)
    })
  })

  describe(`${name}: maintenance`, () => {
    test("replaces a superseded fact with a new identity and keeps the old one as it was", async () => {
      const { core, ref } = await admitted()
      const before = (await read(core, ref)).belief
      const mutations = [create({ claim: "Publications are restricted", basis: citing("S-2") })]
      const update = batch({ operation_id: "op-2", sources: [prepared("S-2", "visibility: restricted\n")], mutations })
      const replacement = committed(await core.commit(update, PROVIDER)).changes[0]!.after
      expect(replacement.belief_id).not.toBe(ref.belief_id)

      const reason = `Superseded by ${beliefKey(replacement)}`
      committed(await submit(core, DREAM, "op-3", { type: "retire", target: ref, reason }))
      const retired = await read(core, { ...ref, revision: 2 })
      const changed = { revision: 2, state: "retired", retirement_reason: reason }
      expect(retired.belief).toEqual({ ...before, ...changed, recorded_at: expect.any(String) } as typeof before)
      expect((await read(core, ref)).belief).toEqual(before)
    })

    test("merges equivalent inferences into one survivor and keeps both histories", async () => {
      const { core, asserted, inferred, duplicate } = await everyKind()
      const before = await draftOf(core, inferred)
      const basis = { ...before.basis, premise_refs: [...before.basis.premise_refs, asserted] }
      const merge: Mutation[] = [
        { type: "revise", target: inferred, draft: { ...before, basis } },
        { type: "retire", target: duplicate, reason: `Same as ${beliefKey(inferred)}` },
      ]
      committed(await submit(core, DREAM, "op-3", ...merge))
      expect((await read(core, { ...inferred, revision: 2 })).belief).toMatchObject({ claim: before.claim, basis })
      const retired = (await read(core, { ...duplicate, revision: 2 })).belief
      expect(retired).toMatchObject({ state: "retired", basis: before.basis })
    })

    test("brings a retired inference back with a revision", async () => {
      const { core, inferred } = await everyKind()
      const draft = await draftOf(core, inferred)
      committed(await submit(core, DREAM, "op-3", { type: "retire", target: inferred, reason: "Looked obsolete" }))
      committed(await submit(core, DREAM, "op-4", { type: "revise", target: { ...inferred, revision: 2 }, draft }))
      const { belief } = await read(core, { ...inferred, revision: 3 })
      expect([belief.state, belief.retirement_reason]).toEqual(["open", undefined])
    })
  })

  describe(`${name}: reads and feed`, () => {
    test("returns the located lines, and says when it cut them", async () => {
      const core = await createCore()
      committed(await core.commit(batch({ sources: [prepared("S-1", "one\ntwo\nthree\n")] }), PROVIDER))
      const text = async (locator: string, maxBytes?: number) => {
        const found = await core.readSource({ source_id: "S-1", locator }, { maxBytes })
        if (found.status !== ReadStatus.Ok) return found.status
        return [new TextDecoder().decode(found.value.bytes), found.value.complete]
      }
      for (const ref of [{ source_id: "S-1" }, { source_id: "S-1", locator: "L2" }]) {
        expect(await core.readSource(ref)).toMatchObject({ value: { ref, complete: true } })
        expect(await core.readSource(ref, { maxBytes: 1 })).toMatchObject({ value: { ref, complete: false } })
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
      const found = await core.readSource({ source_id: "S-1", locator: "L2" })
      expect(found.status === ReadStatus.Ok && [...found.value.bytes]).toEqual([0xe9, 13])
    })

    test("replays every commit in order with its content, and snapshots every head", async () => {
      const { core, ref } = await admitted()
      committed(await submit(core, DREAM, "op-2", { type: "retire", target: ref, reason: "Superseded" }))

      const entries = await core.read({ after: 0, limit: 10 })
      expect(entries.map(entry => entry.commit.watermark)).toEqual([1, 2])
      for (const { commit, revisions } of entries) {
        const contents = revisions.map(({ id, revision }) => ({ belief_id: id, revision }))
        expect(contents).toEqual(commit.changes.map(change => change.after))
      }
      expect(await core.read({ after: 1, limit: 10 })).toEqual(entries.slice(1))
      expect(await core.read({ after: 0, limit: 1 })).toEqual(entries.slice(0, 1))

      const snapshot = await core.snapshot()
      expect(snapshot.watermark).toBe(2)
      expect(snapshot.heads.map(({ revision, state }) => [revision, state])).toEqual([[2, "retired"]])
    })
  })
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex")
}
