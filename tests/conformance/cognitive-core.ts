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
  type PreparedSource,
  ReadStatus,
} from "../../contracts"
import { as, batch, draft, prepared } from "../contract/examples"

// Written out by hand, so that a change to the permission table in the contract has to be made twice.
const ALLOWED: Record<ActorKind, string[]> = {
  provider: ["create observed", "create asserted"],
  investigator: ["create inferred"],
  skeptic: ["create inferred"],
  dream: ["create inferred", "retire observed", "retire asserted", "retire inferred"],
  distiller: [],
  human: [],
  agent: [],
  assistant: [],
}
const statusOf = (actor: ActorKind, action: string) =>
  ALLOWED[actor].includes(action) ? MutationStatus.Committed : MutationStatus.Forbidden
const EVERY_ROLE_AND_KIND = Object.values(ActorKind).flatMap(actor =>
  Object.values(BeliefKind).map(kind => ({ actor, kind })),
)
const EVERY_WRITE = EVERY_ROLE_AND_KIND.flatMap(({ actor, kind }) =>
  (["create", "retire"] as const).map(type => ({ actor, kind, type, status: statusOf(actor, `${type} ${kind}`) })),
)

export type CognitiveCore = LifecycleManager & CanonicalReader & CommitFeed

const PROVIDER = as(ActorKind.Provider)
const INVESTIGATOR = as(ActorKind.Investigator)
const DREAM = as(ActorKind.Dream)
const UNKNOWN = { belief_id: "B-404", revision: 1 }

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
    const infer = create({ kind: "inferred", basis })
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

    test("recognises the same request with its keys in another order and absent values spelled out", async () => {
      const core = await createCore()
      const request = batch()
      const first = await core.commit(request, PROVIDER)
      const respelled = reversedKeys({ ...request, sources: request.sources!.map(withoutVersion) }) as MutationBatch
      expect(Object.keys(respelled)[0]).toBe("mutations")
      expect(await core.commit(respelled, PROVIDER)).toEqual(first)
      await expectUntouched(core, 1)
    })

    test("still returns the original commit after its target has moved on", async () => {
      const { core, inferred, duplicate } = await everyKind()
      const retire: Mutation = { type: "retire", target: duplicate, reason: "The same", replacement: { ref: inferred } }
      const original = await submit(core, DREAM, "op-3", retire)
      committed(await submit(core, DREAM, "op-4", { type: "retire", target: inferred, reason: "Superseded" }))
      expect(await submit(core, DREAM, "op-3", retire)).toEqual(original)
      await expectUntouched(core, 4)
    })

    test.each<[string, Partial<MutationBatch>]>([
      ["a different draft", { mutations: [create({ claim: "Something else" })] }],
      ["different bytes", { sources: [prepared("S-1", "visibility: restricted\n")] }],
      ["other metadata for the same bytes", { sources: [prepared("S-1", "visibility: public\n", { coverage: "An excerpt" })] }],
      ["different causes", { causes: ["signal-9"] }],
      // Each of these would also be refused for a reason of its own.
      ["a write that the role may not make", { mutations: [create({ kind: "inferred" })] }],
      ["bytes that do not match the hash", { sources: [{ ...batch().sources![0]!, bytes: new Uint8Array([1]) }] }],
      ["a source that does not exist", { mutations: [create(), create({ basis: citing("S-404") })] }],
      ["a premise that does not exist", { mutations: [create({ basis: { ...draft().basis, premise_refs: [UNKNOWN] } })] }],
    ])("rejects %s under a used operation ID", async (_, overrides) => {
      const { core } = await admitted()
      expect(await core.commit(batch(overrides), PROVIDER)).toEqual({
        status: MutationStatus.IdempotencyMismatch,
        operation_id: "op-1",
      })
      await expectUntouched(core, 1)
    })
  })

  describe(`${name}: independence from the caller`, () => {
    // A Buffer is a Uint8Array whose slice() does not copy.
    test.each([
      ["a Uint8Array", (bytes: Uint8Array<ArrayBuffer>) => bytes],
      ["a Buffer", (bytes: Uint8Array<ArrayBuffer>) => Buffer.from(bytes)],
    ])("keeps what was submitted when the caller reuses the batch and %s", async (_, as) => {
      const core = await createCore()
      const { source, bytes } = prepared("S-1", "visibility: public\n")
      const submitted = { source, bytes: as(bytes) }
      const request = batch({ causes: ["signal-1"], sources: [submitted] })
      const spoil = () => {
        submitted.bytes.fill(0)
        source.coverage = "Changed"
        request.causes.push("signal-2")
        request.mutations.push(create())
        Object.assign(request.mutations[0]!, create({ claim: "Changed" }))
      }
      const pending = core.commit(request, PROVIDER)
      spoil()
      const commit = committed(await pending)
      spoil()

      expect(commit).toMatchObject({ causes: ["signal-1"], changes: [{ before: null }] })
      expect(await core.findCommit("op-1")).toMatchObject({ value: { causes: ["signal-1"] } })
      expect((await read(core, commit.changes[0]!.after)).belief.claim).toBe(draft().claim)
      const expected = prepared("S-1", "visibility: public\n")
      const stored = await core.readSource({ source_id: "S-1" })
      expect(stored).toMatchObject({ value: { source: expected.source, complete: true } })
      expect(stored.status === ReadStatus.Ok && [...stored.value.bytes]).toEqual([...expected.bytes])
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

    test.each(EVERY_WRITE)("$actor $type $kind: $status", async ({ actor, kind, type, status }) => {
      const beliefs = await everyKind()
      const { core, [kind]: target } = beliefs
      const before = await read(core, target)
      const mutation: Mutation = type === "retire" ? { type, target, reason: "Superseded" } : create({ kind })
      expect((await submit(core, as(actor), "op-3", mutation)).status).toBe(status)
      await expectUntouched(core, status === MutationStatus.Committed ? 3 : 2)
      if (status === MutationStatus.Forbidden) expect(await read(core, target)).toEqual(before)
    })

    test.each(Object.values(ActorKind).filter(kind => kind !== ActorKind.Provider))("forbids captures from %s", async actor => {
      const { core } = await admitted()
      const mutations = [create({ kind: "inferred", basis: citing("S-2") })]
      const write = batch({ ...as(actor), operation_id: "op-2", sources: [prepared("S-2", "new")], mutations })
      expect((await core.commit(write, as(actor))).status).toBe(MutationStatus.Forbidden)
      expect(await core.readSource({ source_id: "S-2" })).toEqual({ status: ReadStatus.NotFound })
    })
  })

  describe(`${name}: lifecycle`, () => {
    test("returns changes in the order of the mutations, and publishes them in that order", async () => {
      const { core, inferred } = await everyKind()
      const before = await draftOf(core, inferred)
      const infer = (claim: string): Mutation => ({ type: "create", draft: { ...before, claim } })
      const retire: Mutation = { type: "retire", target: inferred, reason: "Superseded" }
      const commit = committed(await submit(core, DREAM, "op-3", infer("first"), retire, infer("third")))

      expect(commit.changes.map(change => change.before)).toEqual([null, inferred, null])
      const expected = ["first", before.claim, "third"]
      const stored = await Promise.all(commit.changes.map(change => read(core, change.after)))
      expect(stored.map(({ belief }) => belief.claim)).toEqual(expected)
      const [entry] = await core.read({ after: 2, limit: 1 })
      expect(entry?.revisions.map(({ claim }) => claim)).toEqual(expected)
    })

    test.each<[string, (target: BeliefRef, draft: BeliefDraft) => unknown]>([
      ["a revise", (target, draft) => ({ type: "revise", target, draft: { ...draft, scope: "Narrower" } })],
      ["a retirement that carries new content", (target, draft) => ({ type: "retire", target, reason: "Wrong", draft })],
      ["a create that names an existing ID", ({ belief_id }, draft) => ({ type: "create", draft: { ...draft, id: belief_id } })],
      ["an open draft", (_, draft) => ({ type: "create", draft: { ...draft, state: "open" } })],
      ["a held draft", (_, draft) => ({ type: "create", draft: { ...draft, state: "held" } })],
      ["a draft that is already retired", (_, draft) => ({ type: "create", draft: { ...draft, state: "retired" } })],
    ])("has no way to submit %s", async (_, mutationOf) => {
      const { core, inferred } = await everyKind()
      const before = await read(core, inferred)
      const mutation = mutationOf(inferred, await draftOf(core, inferred)) as Mutation
      expect((await submit(core, DREAM, "op-3", mutation)).status).toBe(MutationStatus.Invalid)
      await expectUntouched(core, 2)
      expect(await read(core, inferred)).toEqual(before)
    })

    test("reports the current head on conflict and applies nothing from the batch", async () => {
      const { core, inferred } = await everyKind()
      const retire: Mutation = { type: "retire", target: inferred, reason: "Superseded" }
      committed(await submit(core, DREAM, "op-3", retire))
      expect(await submit(core, DREAM, "op-4", { type: "create", draft: await draftOf(core, inferred) }, retire)).toEqual({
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

    test("rejects an unknown target, and a retired one, which stays as it is", async () => {
      const { core, inferred } = await everyKind()
      const status = async (id: string, mutation: Mutation) => (await submit(core, DREAM, id, mutation)).status
      expect(await status("op-3", { type: "retire", target: UNKNOWN, reason: "Gone" })).toBe(MutationStatus.Invalid)
      expect(await status("op-4", { type: "retire", target: inferred, reason: "Old" })).toBe(MutationStatus.Committed)
      const retired = { ...inferred, revision: 2 }
      const before = await read(core, retired)
      expect(await status("op-5", { type: "retire", target: retired, reason: "Again" })).toBe(MutationStatus.Invalid)
      expect(await read(core, retired)).toEqual(before)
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

    test("corrects a claim in one commit: a new ID, and the old one retired with a link to it", async () => {
      const { core, inferred } = await everyKind()
      const before = (await read(core, inferred)).belief
      const correction: Mutation[] = [
        { type: "retire", target: inferred, reason: "The scope was too wide", replacement: { mutationIndex: 1 } },
        { type: "create", draft: { ...(await draftOf(core, inferred)), scope: "Narrower" } },
      ]
      const { changes } = committed(await submit(core, DREAM, "op-3", ...correction))
      const created = changes[1]!.after
      expect(created).toEqual({ belief_id: expect.any(String) as unknown as string, revision: 1 })
      expect(created.belief_id).not.toBe(inferred.belief_id)
      expect((await read(core, created)).belief).toMatchObject({ scope: "Narrower", state: "active" })
      const link = { state: "retired", retirement_reason: "The scope was too wide", replaced_by: created } as const
      expect((await read(core, changes[0]!.after)).belief).toEqual({
        ...before,
        ...link,
        revision: 2,
        recorded_at: expect.any(String) as unknown as string,
      })
      expect((await read(core, inferred)).belief).toEqual(before)
      const [entry] = await core.read({ after: 2, limit: 1 })
      expect(entry!.revisions[0]).toMatchObject(link)
    })

    test("merges equivalent inferences into a new one that keeps the evidence of both", async () => {
      const { core, asserted, inferred, duplicate } = await everyKind()
      const before = await draftOf(core, inferred)
      const basis = { ...before.basis, premise_refs: [...before.basis.premise_refs, asserted] }
      const merge: Mutation[] = [
        { type: "create", draft: { ...before, basis } },
        ...[inferred, duplicate].map(
          (target): Mutation => ({ type: "retire", target, reason: "Says the same", replacement: { mutationIndex: 0 } }),
        ),
      ]
      const [survivor, ...retired] = committed(await submit(core, DREAM, "op-3", ...merge)).changes.map(({ after }) => after)
      expect((await read(core, survivor!)).belief).toMatchObject({ claim: before.claim, basis })
      for (const ref of retired) {
        expect((await read(core, ref)).belief).toMatchObject({ state: "retired", replaced_by: survivor, basis: before.basis })
      }
    })

    test("links a retired fact to a newer one that is already recorded", async () => {
      const { core, observed, asserted } = await everyKind()
      committed(await submit(core, DREAM, "op-3", { type: "retire", target: observed, reason: "Decided otherwise", replacement: { ref: asserted } }))
      expect((await read(core, { ...observed, revision: 2 })).belief.replaced_by).toEqual(asserted)
    })

    test.each<[string, (kinds: Awaited<ReturnType<typeof everyKind>>, draft: BeliefDraft) => Mutation[]]>([
      ["an unknown Belief", ({ inferred }) => [{ type: "retire", target: inferred, reason: "x", replacement: { ref: UNKNOWN } }]],
      ["itself", ({ inferred }) => [{ type: "retire", target: inferred, reason: "x", replacement: { ref: inferred } }]],
      [
        "a Belief that the batch retires too",
        ({ inferred, duplicate }) => [
          { type: "retire", target: inferred, reason: "x", replacement: { ref: duplicate } },
          { type: "retire", target: duplicate, reason: "x" },
        ],
      ],
      ["a mutation that creates nothing", ({ inferred }) => [{ type: "retire", target: inferred, reason: "x", replacement: { mutationIndex: 0 } }]],
      ["a mutation that does not exist", ({ inferred }) => [{ type: "retire", target: inferred, reason: "x", replacement: { mutationIndex: 7 } }]],
      ["an inference in place of an observation", ({ observed, inferred }) => [{ type: "retire", target: observed, reason: "x", replacement: { ref: inferred } }]],
      [
        "a new inference in place of a statement",
        ({ asserted }, draft) => [{ type: "create", draft }, { type: "retire", target: asserted, reason: "x", replacement: { mutationIndex: 0 } }],
      ],
    ])("refuses a replacement by %s and keeps nothing", async (_, mutationsOf) => {
      const kinds = await everyKind()
      const { core, inferred } = kinds
      const mutations = mutationsOf(kinds, await draftOf(core, inferred))
      expect((await submit(core, DREAM, "op-3", ...mutations)).status).toBe(MutationStatus.Invalid)
      await expectUntouched(core, 2)
      expect((await core.snapshot()).heads.every(({ state }) => state === "active")).toBe(true)
    })

    test("refuses a replacement that was retired in the meantime, by its old and by its new revision", async () => {
      const { core, inferred, duplicate } = await everyKind()
      committed(await submit(core, DREAM, "op-3", { type: "retire", target: duplicate, reason: "Superseded" }))
      const retire = (replacement: BeliefRef): Mutation => ({ type: "retire", target: inferred, reason: "x", replacement: { ref: replacement } })
      const head = { ...duplicate, revision: 2 }
      expect(await submit(core, DREAM, "op-4", retire(duplicate))).toEqual({
        status: MutationStatus.Conflict,
        conflicts: [{ target: duplicate, head }],
      })
      expect((await submit(core, DREAM, "op-5", retire(head))).status).toBe(MutationStatus.Invalid)
      await expectUntouched(core, 3)
    })
  })

  describe(`${name}: ancestry`, () => {
    // Follows every premise down to the captures, as an explanation does.
    async function evidenceOf(core: CognitiveCore, ref: BeliefRef): Promise<string[]> {
      const { source_refs, premise_refs } = (await read(core, ref)).belief.basis
      const captures = source_refs.map(async source => {
        const found = await core.readSource(source)
        if (found.status !== ReadStatus.Ok) throw new Error(found.status)
        return [new TextDecoder().decode(found.value.bytes)]
      })
      return (await Promise.all([...captures, ...premise_refs.map(premise => evidenceOf(core, premise))])).flat()
    }

    test("leads from a retired inference to the captured bytes after every premise was retired", async () => {
      const { core, observed, asserted, inferred, duplicate } = await everyKind()
      const basis = { source_refs: [], premise_refs: [inferred, asserted], reason: "Both hold" }
      const top = committed(await submit(core, DREAM, "op-3", create({ kind: "inferred", basis }))).changes[0]!.after
      const before = await Promise.all([top, inferred, observed].map(ref => read(core, ref)))
      const retirements = [top, inferred, duplicate, asserted, observed].map(
        (target): Mutation => ({ type: "retire", target, reason: "Superseded" }),
      )
      committed(await submit(core, DREAM, "op-4", ...retirements))

      const bytes = "visibility: public\n"
      for (const ref of [top, { ...top, revision: 2 }]) expect(await evidenceOf(core, ref)).toEqual([bytes, bytes])
      const after = await Promise.all([top, inferred, observed].map(ref => read(core, ref)))
      expect(after.map(({ belief }) => belief)).toEqual(before.map(({ belief }) => belief))
      expect(after.map(({ head }) => head.revision)).toEqual([2, 2, 2])
    })
  })

  describe(`${name}: reads and feed`, () => {
    test.each<[string, BeliefRef]>([
      ["an unknown Belief", UNKNOWN],
      ["an ID that cannot be stored", { belief_id: "B-\u0000", revision: 1 }],
      ["an unpaired surrogate", { belief_id: "B-\ud800", revision: 1 }],
      ["revision zero", { belief_id: "B-1", revision: 0 }],
      ["a fractional revision", { belief_id: "B-1", revision: 1.5 }],
      ["a revision beyond any integer", { belief_id: "B-1", revision: Number.POSITIVE_INFINITY }],
    ])("finds nothing under %s", async (_, ref) => {
      const { core } = await admitted()
      expect(await core.get(ref)).toEqual({ status: ReadStatus.NotFound })
      expect(await core.readSource({ source_id: ref.belief_id })).toEqual({ status: ReadStatus.NotFound })
      expect(await core.findCommit(ref.belief_id)).toEqual({ status: ReadStatus.NotFound })
    })

    const TEXT = "text/plain"
    const OK = (bytes: string, complete = true) => ({ bytes, complete })
    test.each<[string, string, string, string | undefined, number | undefined, ReturnType<typeof OK> | null]>([
      ["a whole empty capture", TEXT, "", undefined, undefined, OK("")],
      ["no byte of an empty capture", TEXT, "", undefined, 0, OK("")],
      ["no byte of a capture", TEXT, "a", undefined, 0, OK("", false)],
      ["a line of an empty capture", TEXT, "", "L1", undefined, null],
      ["an empty line", TEXT, "a\n\nb", "L2", undefined, OK("")],
      ["an empty first line", TEXT, "\n", "L1", undefined, OK("")],
      ["a line after the last line feed", TEXT, "\n", "L2", undefined, null],
      ["a last line without a line feed", TEXT, "a\nbc", "L2", undefined, OK("bc")],
      ["a range that ends after the last line", TEXT, "a\nbc", "L2-L3", undefined, null],
      ["a range that ends after the last line feed", TEXT, "a\n", "L1-L2", undefined, null],
      ["every line", TEXT, "a\nbc\n", "L1-L2", undefined, OK("a\nbc")],
      ["a line that ends with CRLF", TEXT, "a\r\nb\r\n", "L1", undefined, OK("a\r")],
      ["a range with CRLF inside", TEXT, "a\r\nb\r\n", "L1-L2", undefined, OK("a\r\nb\r")],
      ["a capture with carriage returns only", TEXT, "a\rb", "L2", undefined, null],
      ["exactly as many bytes as a line has", TEXT, "a\nbcd\ne", "L2", 3, OK("bcd")],
      ["one byte less than a line has", TEXT, "a\nbcd\ne", "L2", 2, OK("bc", false)],
      ["more bytes than there are", TEXT, "a\nbcd", undefined, 100, OK("a\nbcd")],
      ["half of a character", TEXT, "\u00e9", undefined, 1, OK("\u00c3", false)],
      ["a line of markdown", "text/markdown; charset=utf-8", "a\nb", "L2", undefined, OK("b")],
      ["a line of a capture that is not text", "application/json", "a\nb", "L2", undefined, null],
      ["a capture that is not text", "application/json", "a\nb", undefined, 2, OK("a\n", false)],
      ["a locator that names no lines", TEXT, "a", "near the top", undefined, null],
      ["a reversed range", TEXT, "a\nb", "L2-L1", undefined, null],
    ])("reads %s truthfully, and admits only a citation that exists", async (_, media_type, text, locator, maxBytes, expected) => {
      const core = await createCore()
      const captures = [prepared("S-1", text, { media_type })]
      committed(await core.commit(batch({ sources: captures }), PROVIDER))
      const ref = { source_id: "S-1", ...(locator !== undefined && { locator }) }
      const found = await core.readSource(ref, { maxBytes })
      const seen = found.status === ReadStatus.Ok ? OK(latin1(found.value.bytes), found.value.complete) : null
      expect(seen).toEqual(expected)

      const admitted = expected ? MutationStatus.Committed : MutationStatus.Invalid
      const citation = create({ basis: { ...draft().basis, source_refs: [ref] } })
      const stored = batch({ operation_id: "op-2", sources: undefined, mutations: [citation] })
      expect((await core.commit(stored, PROVIDER)).status).toBe(admitted)
    })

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

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1")

const withoutVersion = ({ source, bytes }: PreparedSource) => ({
  source: { ...source, origin: { ...source.origin, version: undefined } },
  bytes,
})

function reversedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversedKeys)
  if (value === null || typeof value !== "object" || value instanceof Uint8Array) return value
  return Object.fromEntries(Object.entries(value).reverse().map(([key, part]) => [key, reversedKeys(part)]))
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex")
}
