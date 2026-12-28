// What a development case runs on, so that the paid runners and the offline command share the code of the cases.
import type { ActorKind, CanonicalReader, CognitiveRead, LifecycleManager, ModelGateway } from "@beliefloop/contracts"
import type { Application } from "../src/composition"
import { createCanonicalStores } from "../src/infrastructure/postgres/canonical-stores"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { createTraceRecorder, type TraceReaderPorts, type TraceStore } from "../src/modules/trace"
import { createRunner } from "../src/runtime/runner"
import { systemClock } from "../src/shared/clock"
import { indexCorpus } from "./joint-corpus"

export type World = {
  core: Pick<LifecycleManager & CanonicalReader, "commit" | "get">
  read: CognitiveRead
  generation(role: ActorKind): ModelGateway
  store: TraceStore
  facts: TraceReaderPorts["facts"]
  now(): Date
  // Brings the index up to what was committed.
  index(): Promise<unknown>
  refreshClusters(): Promise<unknown>
}

export const worldOf = (app: Application): World => ({
  core: app.core,
  read: app.memory.read,
  generation: role => app.models.generation(role),
  store: createPostgresTraceStore(app.database),
  facts: createCanonicalStores(app.database),
  now: () => new Date(),
  index: () => indexCorpus(app),
  refreshClusters: () => app.memory.clusters.refresh(),
})

export const runnerOf = ({ store, now }: Pick<World, "store" | "now">) =>
  createRunner({ clock: systemClock, log: () => {}, graceMs: 5_000, recorderOf: run => createTraceRecorder({ store, now }, run) })

export const eventsOf = async (store: TraceStore, taskId: string) =>
  (await Promise.all((await store.runsOf(taskId)).map(runId => store.findRun(runId)))).flatMap(run => run?.events ?? [])
