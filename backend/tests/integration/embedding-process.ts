// Run by reliability-embedding-recovery.test.ts as a process of its own: one sync of the real projection with a SIMULATED provider
// of embeddings on localhost. It can kill itself at one boundary.
import type { ValueOf } from "@beliefloop/contracts"
import { createModels, createProviderRegistry, PROVIDERS } from "../../src/infrastructure/models"
import { type Database, openDatabase } from "../../src/infrastructure/postgres/database"
import { createProjectionStore } from "../../src/infrastructure/postgres/projection-store"
import { createMemory, type ProjectionStore } from "../../src/modules/memory"
import { createStoredCore } from "./canonical"
import { type EmbeddingName, embeddingDefaults } from "./embedding-support"
import { memoryUrlOf } from "./support"

export const Boundary = {
  Snapshot: "the snapshot is read",
  Embedded: "every vector of the snapshot is there",
  PartOfLoad: "a part of the snapshot is stored",
  Loaded: "the snapshot is stored",
  Applying: "a step of the replay is written and not committed",
  Applied: "a step of the replay is stored",
  Activating: "the switch is written and not committed",
  Activated: "the switch is stored",
} as const
export type Boundary = ValueOf<typeof Boundary>
export type EmbeddingProcess = { databaseUrl: string; vendorUrl: string; model: EmbeddingName; earlier: EmbeddingName; diesAt?: Boundary }

if (import.meta.main) {
  const { databaseUrl, vendorUrl, model, earlier, diesAt } = JSON.parse(process.env.SIMULATION!) as EmbeddingProcess
  const reached = (boundary: Boundary) => {
    if (boundary === diesAt) process.kill(process.pid, "SIGKILL")
  }
  const embeddingOf = (name: EmbeddingName) => createModels(embeddingDefaults(vendorUrl, name), { NO_SUCH_KEY: "sk-simulated" }, undefined, createProviderRegistry([...PROVIDERS.values()])).embedding

  const storage = openDatabase(memoryUrlOf(databaseUrl))
  let inside: Boundary | null = null
  let parts = 0
  let loaded: string | null = null
  const watched: Database = {
    ...storage,
    transaction: async work => {
      const result = await storage.transaction(async queries => {
        const done = await work(queries)
        if (inside) reached(inside)
        return done
      })
      if (inside === null && ++parts === 2) reached(Boundary.PartOfLoad)
      return result
    },
  }
  const store = createProjectionStore(watched)
  const around = <T extends unknown[], R>(work: (...input: T) => Promise<R>, during: Boundary, after: Boundary) => async (...input: T) => {
    inside = during
    const result = await work(...input)
    inside = null
    reached(after)
    return result
  }
  const killing: ProjectionStore = {
    ...store,
    async load(...input) {
      reached(Boundary.Embedded)
      parts = 0
      loaded = input[0].id
      const isLoaded = await store.load(...input)
      reached(Boundary.Loaded)
      return isLoaded
    },
    // Not a step of the earlier index, which goes on meanwhile.
    apply: (...input) => (input[0] === loaded ? around(store.apply, Boundary.Applying, Boundary.Applied) : store.apply)(...input),
    activate: around(store.activate, Boundary.Activating, Boundary.Activated),
  }
  const core = createStoredCore(openDatabase(databaseUrl))
  const canonical = {
    ...core,
    async snapshot() {
      const snapshot = await core.snapshot()
      reached(Boundary.Snapshot)
      return snapshot
    },
  }
  const report = await createMemory({ canonical, store: killing, encoder: embeddingOf(model), priorEncoders: [embeddingOf(earlier)] }).sync.catchUp()
  console.log(JSON.stringify({ ...report, peakMemoryBytes: process.resourceUsage().maxRSS * 1024 }))
  process.exit(0)
}
