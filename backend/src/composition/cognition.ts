import { ActorKind, topicsOf } from "@beliefloop/contracts"
import { SYNC_HISTORY } from "@beliefloop/contracts/http"
import { readGitHubToken } from "../application/github-settings"
import { createGitHubReader } from "../infrastructure/github/reader"
import { createIntakeStore } from "../infrastructure/postgres/intake-store"
import { createInteractionStore } from "../infrastructure/postgres/interaction-store"
import { createTopicStore } from "../infrastructure/postgres/topic-store"
import { createIngestion } from "../modules/ingestion"
import { createInteraction, type Interaction } from "../modules/interaction"
import { createCandidateReviewer, createSkeptic } from "../modules/investigation"
import { createSources } from "../modules/sources"
import { createTopics, type Topics } from "../modules/topics"
import { createTraceRecorder } from "../modules/trace"
import { createRunner } from "../runtime/runner"
import { handResolutionsOver, maintainProjections, pollSources } from "./background"
import type { CognitiveServices, CompositionOptions } from "./options"
import type { Foundation } from "./platform"

// What brings knowledge in (M2), what people do with findings (M6) and the background work of both. It starts nothing.
export function createCognition(foundation: Foundation, options: Pick<CompositionOptions, "github" | "gitHubUrl" | "sourcesPolicy">) {
  const { clock, log, settings, database, memoryStorage, stores, traces, core, models, memory, paidWorkOf, gitHubCredential, runtimeSettings, modelSettings } = foundation
  const now = () => clock.now()
  const ingestion = createIngestion({
    lifecycle: core,
    gateway: models.generation(ActorKind.Provider),
    runner: createRunner({ clock, log, graceMs: settings.graceMs, recorderOf: run => createTraceRecorder({ store: traces, now }, run) }),
    now,
  })
  const topics: Topics = createTopics({
    store: createTopicStore(database),
    tickets: { tagged: (tagIds, personId) => interaction.tagged(tagIds, personId) },
    beliefsOf: stores.catalog.named,
    clock,
    activeAt: settings.topicActiveAt,
  })
  const interaction: Interaction = createInteraction({
    store: createInteractionStore(database),
    tagsOf: ({ record, approval }) => topics.bind(topicsOf(record, approval.disposition.candidate.output)),
    beliefs: core,
    deliver: ingestion.human.deliver,
    clock,
    attempts: settings.attempts,
    retryDelayMs: settings.retryDelayMs,
    leaseMs: settings.handoffLeaseMs,
    paidWork: paidWorkOf(ActorKind.Provider),
  })
  const sources = createSources({
    store: createIntakeStore(database, SYNC_HISTORY),
    github: options.github ?? createGitHubReader({ token: () => readGitHubToken(gitHubCredential), apiUrl: options.gitHubUrl, now }),
    ingestion,
    canonical: core,
    clock,
    log,
    policy: options.sourcesPolicy,
    findings: interaction,
    paidWork: paidWorkOf(ActorKind.Provider),
    credentialVersion: async () => (await gitHubCredential.current()).version,
    syncEveryMs: async () => (await runtimeSettings.policies()).syncEveryMs,
  })
  return {
    ingestion,
    topics,
    interaction,
    sources,
    collection: pollSources(sources, clock, log, settings),
    projections: maintainProjections(memory, memoryStorage, clock, log, async () => (await modelSettings.current()).current.version, settings),
    resolutions: handResolutionsOver(interaction, clock, log, settings),
  }
}
export type Cognition = ReturnType<typeof createCognition>

export function defaultServices({ memory, models }: Pick<Foundation, "memory" | "models">, { interaction, topics }: Pick<Cognition, "interaction" | "topics">): CognitiveServices {
  const skepticPorts = { read: memory.read, gateway: models.generation(ActorKind.Skeptic) }
  return { reviewer: createCandidateReviewer(skepticPorts), skeptic: createSkeptic({ ...skepticPorts, topics }), publisher: interaction, tickets: interaction }
}
