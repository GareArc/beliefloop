import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { type BeliefRef, beliefKey, type JsonValue, SearchResult } from "@beliefloop/contracts"
import { createProjectionStore } from "../../src/infrastructure/postgres/projection-store"
import type { IndexedDocument } from "../../src/modules/memory"
import { seedsOf } from "../../src/modules/memory/hybrid"
import { arrangeMemory, encoderA, observe } from "./memory-support"
import { createMemoryDatabase } from "./support"

// Two Belief Spaces that hold the same knowledge differ in the random IDs of their Beliefs and in the order in which these
// were recorded. A search has to return the same knowledge in the same order from both, above all where a limit cuts.
setDefaultTimeout(60_000)
const OUTSIDE = { outsideRun: true } as const
const drops: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(drops.splice(0).map(drop => drop()))
})

const reversed = <T>(items: T[]) => items.toReversed()
const turned = <T>(items: T[]) => [...items.slice(5), ...items.slice(0, 5)]

// ---- The store alone, with chosen IDs

type Entry = { name: string; text: string; sources?: string[]; premises?: string[] }
// Ascending IDs in one Space, descending in the next, and other insertion orders. Every result is given by name.
const SPACES = [
  { idOf: (place: number) => `B-${100 + place}`, order: <T>(items: T[]) => items },
  { idOf: (place: number) => `B-${900 - place}`, order: reversed },
  { idOf: (place: number) => `B-${(place * 37) % 101}`, order: turned },
]

async function inEverySpace<T>(entries: Entry[], read: (space: { store: ReturnType<typeof createProjectionStore>; indexId: string; refOf(name: string): BeliefRef; nameOf(ref: BeliefRef): string }) => Promise<T>): Promise<T[]> {
  const { database, drop } = await createMemoryDatabase()
  drops.push(drop)
  const store = createProjectionStore(database)
  const encoder = encoderA()
  const { vectors } = await encoder.embed(entries.map(({ text }) => text))
  const results: T[] = []
  for (const [number, { idOf, order }] of SPACES.entries()) {
    const ids = new Map(entries.map(({ name }, place) => [name, idOf(place)]))
    const names = new Map([...ids].map(([name, id]) => [id, name]))
    const refOf = (name: string) => ({ belief_id: ids.get(name)! })
    const documents = entries.map(({ name, text, sources = [`S-${name}`], premises = [] }, place): IndexedDocument => ({ ref: refOf(name), state: "active", text, sources, premises: premises.map(refOf), vector: vectors[place]! }))
    const indexId = `space-${number}`
    await store.load({ id: indexId, space: encoder.space }, 1, order(documents))
    await store.activate(indexId)
    results.push(await read({ store, indexId, refOf, nameOf: ref => names.get(ref.belief_id)! }))
  }
  return results
}

const LETTERS = ["kilo", "alfa", "mike", "echo", "zulu", "golf", "papa", "bravo", "tango", "delta", "victor", "hotel"]
// All hold the words of the query, so they score the same in the lexical channel.
const TIED: Entry[] = LETTERS.map(letter => ({ name: letter, text: `Locker ${letter}\nstays locked overnight` }))

test("a limit keeps the same of equally scored lexical candidates, whatever their IDs and the order of insertion", async () => {
  const kept = await inEverySpace(TIED, async ({ store, indexId, nameOf }) => {
    const view = await store.view({ indexId, text: "stays locked overnight", vector: null, limit: 4, includeRetired: false, seedsFor: () => [] })
    expect(new Set(view!.lexical.map(({ score }) => score)).size).toBe(1)
    return view!.lexical.map(({ ref }) => nameOf(ref))
  })
  expect(kept[0]).toHaveLength(4)
  expect(kept[1]).toEqual(kept[0]!)
  expect(kept[2]).toEqual(kept[0]!)
})

test("a limit keeps the same of equally scored semantic candidates", async () => {
  // The simulated encoder counts words, so another order of the same words has the same vector.
  const words = ["pump", "valve", "gauge", "pipe"]
  const entries = words.flatMap(first => words.filter(word => word !== first).map(second => [first, second, ...words.filter(word => word !== first && word !== second)].join(" "))).map(text => ({ name: text, text }))
  const kept = await inEverySpace(entries, async ({ store, indexId, nameOf }) => {
    const { vectors } = await encoderA().embed(["pump valve"])
    const view = await store.view({ indexId, text: "-", lexical: false, vector: vectors[0]!, limit: 5, includeRetired: false, seedsFor: () => [] })
    expect(new Set(view!.semantic.map(({ score }) => score)).size).toBe(1)
    return view!.semantic.map(({ ref }) => nameOf(ref))
  })
  expect(kept[0]).toHaveLength(5)
  expect(kept[1]).toEqual(kept[0]!)
  expect(kept[2]).toEqual(kept[0]!)
})

test("a limit keeps the same of the neighbors with one relation, and relations keep their order", async () => {
  const entries: Entry[] = [
    { name: "start", text: "Start", sources: ["S-shared"], premises: ["premise"] },
    { name: "premise", text: "Zz the premise", sources: ["S-own"] },
    { name: "dependent", text: "Zz the dependent", sources: [], premises: ["start"] },
    ...LETTERS.map(letter => ({ name: letter, text: `Neighbor ${letter}`, sources: ["S-shared"] })),
  ]
  const kept = await inEverySpace(entries, async ({ store, indexId, refOf, nameOf }) => {
    const view = await store.neighbors(indexId, [refOf("start")], { limit: 5, includeRetired: false })
    return view!.neighbors.map(({ ref }) => nameOf(ref))
  })
  expect(kept[0]!.slice(0, 2)).toEqual(["premise", "dependent"])
  expect(kept[1]).toEqual(kept[0]!)
  expect(kept[2]).toEqual(kept[0]!)
})

test("a better score stays first, however the texts are spelled", async () => {
  const entries: Entry[] = [
    { name: "exact", text: "zz stays locked overnight" },
    { name: "close", text: "aa stays locked over the night" },
    { name: "far", text: "aa stays open" },
  ]
  const kept = await inEverySpace(entries, async ({ store, indexId, nameOf }) => {
    const view = await store.view({ indexId, text: "stays locked overnight", vector: null, limit: 3, includeRetired: false, seedsFor: () => [] })
    expect(view!.lexical.map(({ score }) => score)).toEqual(view!.lexical.map(({ score }) => score).toSorted((a, b) => b - a))
    return view!.lexical.map(({ ref }) => nameOf(ref))
  })
  for (const names of kept) expect(names).toEqual(["exact", "close", "far"])
})

test("the same words from other sources are ordered by the source, and true duplicates are interchangeable", async () => {
  const text = "The gate stays locked overnight"
  const entries: Entry[] = [
    ...["S-4", "S-2", "S-9", "S-7", "S-1"].map(source => ({ name: `once ${source}`, text, sources: [source] })),
    { name: "twin one", text, sources: ["S-3"] },
    { name: "twin two", text, sources: ["S-3"] },
  ]
  const kept = await inEverySpace(entries, async ({ store, indexId, nameOf }) => {
    const view = await store.view({ indexId, text: "gate stays locked", vector: null, limit: 5, includeRetired: false, seedsFor: () => [] })
    // Both twins say the same with the same evidence, so only their ID tells them apart and either may come first.
    return view!.lexical.map(({ ref }) => entries.find(({ name }) => name === nameOf(ref))!.sources![0])
  })
  for (const sources of kept) expect(sources).toEqual(["S-1", "S-2", "S-3", "S-3", "S-4"])
})

test("equally ranked candidates of two channels lead to the same fused seeds and neighbors", async () => {
  const entries: Entry[] = [...TIED, ...LETTERS.map(letter => ({ name: `linked ${letter}`, text: `Note about ${letter}`, sources: [`S-${letter}`] }))]
  const found = await inEverySpace(entries, async ({ store, indexId, nameOf }) => {
    const { vectors } = await encoderA().embed(["stays locked overnight"])
    const view = await store.view({ indexId, text: "stays locked overnight", vector: vectors[0]!, limit: 6, includeRetired: false, seedsFor: seedsOf })
    return { seeds: seedsOf(view!.lexical, view!.semantic).map(nameOf), neighbors: view!.neighbors.map(({ ref, via }) => `${nameOf(ref)} via ${nameOf(via)}`) }
  })
  expect(found[0]!.seeds).toHaveLength(5)
  expect(found[1]).toEqual(found[0]!)
  expect(found[2]).toEqual(found[0]!)
})

// ---- The whole search, over Beliefs with the random IDs that Lifecycle gives them

async function arrangeSpace(order: <T>(items: T[]) => T[]) {
  const arranged = await arrangeMemory()
  drops.push(arranged.drop)
  const refs = new Map<string, BeliefRef>()
  for (const letter of order(LETTERS)) refs.set(letter, await observe(arranged.core, letter, { subject: `Locker ${letter}`, claim: "It stays locked overnight" }))
  await arranged.memory.sync.catchUp()
  await arranged.memory.clusters.refresh()
  const names = new Map([...refs].map(([name, ref]) => [beliefKey(ref), name]))
  const search = async (limit = 4) => SearchResult.parse(await arranged.memory.read.search({ text: "stays locked overnight", limit }, OUTSIDE)).hits.map(hit => names.get(beliefKey(hit)))
  const invoke = async (name: string, input: JsonValue) => (await arranged.memory.read.invoke(name, input, OUTSIDE)).hits.map(hit => names.get(beliefKey(hit)))
  return { ...arranged, refs, search, invoke }
}

test("two Belief Spaces with the same knowledge answer a search alike, again and after a rebuild", async () => {
  const [one, other] = await Promise.all([arrangeSpace(items => items), arrangeSpace(reversed)])
  expect([...one.refs.values()]).not.toEqual([...other.refs.values()])
  const found = await one.search()
  expect(found).toHaveLength(4)
  expect(await one.search()).toEqual(found)
  expect(await other.search()).toEqual(found)
  const [all, otherAll] = [await one.search(LETTERS.length), await other.search(LETTERS.length)]
  expect(all).toHaveLength(LETTERS.length)
  expect(otherAll).toEqual(all)
  for (const capability of ["memory.lexical_search", "memory.semantic_search"]) {
    const input = { text: "stays locked overnight", limit: 4 }
    expect(await other.invoke(capability, input)).toEqual(await one.invoke(capability, input))
  }
  await other.memory.sync.rebuild()
  expect(await other.search()).toEqual(found)
})
