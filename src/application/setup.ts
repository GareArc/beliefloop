import type { Id, Timestamp } from "../../contracts"
import {
  ApiError,
  ApiErrorCode,
  type CompletionBlock,
  type Handlers,
  MemberRole,
  type NextAction,
  type Onboarding,
  type Principal,
  type SETUP_OPERATIONS,
  SetupStepId,
  type WorkspaceSetup,
} from "../../contracts/http"
import type { ModelReadiness } from "../modules/models"
import type { People } from "./people"
import { ACTIONS, type BeliefFacts, countsOf, type IntakeFacts, modelAction, modelOf, type OperationalRecords, type ProcessFacts, repositoryFacts, type RepositoryFacts, type WorkFacts } from "./status"

export type Completion = { at: Timestamp; by: Id }

// The only durable state: that the shared setup is done, and that a member has seen the welcome. Both are written once,
// and of several writers the first one stands.
export interface SetupStore {
  completion(workspaceId: Id): Promise<Completion | null>
  // Returns the completion that stands.
  complete(workspaceId: Id, completion: Completion): Promise<Completion>
  acknowledgement(personId: Id): Promise<Timestamp | null>
  acknowledge(personId: Id, at: Timestamp): Promise<Timestamp>
  // Both for one member in one query, because every open screen asks for them with its session.
  welcome(workspaceId: Id, personId: Id): Promise<{ setupCompletedAt: Timestamp | null; onboardedAt: Timestamp | null }>
}

export type SetupPorts = {
  workspaceId: Id
  store: SetupStore
  records: Pick<OperationalRecords, "intake" | "repositories" | "beliefs">
  people: Pick<People, "find">
  process: Pick<ProcessFacts, "models" | "hasGitHubToken" | "areSourcesHalted">
  now(): Date
}

type Steps = WorkspaceSetup["steps"]
type Facts = { models: ModelReadiness; intake: IntakeFacts; beliefs: BeliefFacts; repositories: RepositoryFacts; hasGitHubToken: boolean }

const has = ({ active, retired }: BeliefFacts) => active + retired > 0
const isRead = ({ admitted, empty }: WorkFacts) => admitted + empty > 0
const done = { state: "done" as const, needs: [] }
const open = (...needs: NextAction[]) => ({ state: "open" as const, needs })
const blocked = (...needs: NextAction[]) => ({ state: "blocked" as const, needs })

// Everything that is read for the steps comes from the records of this moment. So a deployment from before the setup existed
// shows as done what it has, and nothing has to be read again.
export function createSetupService({ workspaceId, store, records, people, process, now }: SetupPorts) {
  async function factsNow(): Promise<Facts> {
    const at = now()
    const [models, intake, beliefs, repositories, hasGitHubToken] = await Promise.all([process.models(), records.intake(at), records.beliefs(), records.repositories(at), process.hasGitHubToken()])
    return { models, intake, beliefs, repositories: repositoryFacts(repositories, at), hasGitHubToken }
  }

  function guidanceStep({ guidanceCount, documentCount }: IntakeFacts) {
    if (guidanceCount > 0) return done
    return documentCount > 0 ? open(ACTIONS.markGuidance, ACTIONS.addDocument) : open(ACTIONS.addDocument)
  }

  function repositoryStep({ total, enabled, connected, refused }: RepositoryFacts, hasGitHubToken: boolean) {
    if (connected > 0) return done
    if (total === 0) return open(ACTIONS.addRepository)
    if (enabled === 0) return open(ACTIONS.enableRepository, ACTIONS.addRepository)
    if (refused === 0) return open(ACTIONS.checkRepository)
    return blocked(ACTIONS.checkRepository, ...(hasGitHubToken ? [] : [ACTIONS.setGitHubToken]), ACTIONS.addRepository)
  }

  function ingestionStep({ models, intake: { documents, pullRequests }, beliefs, repositories }: Facts) {
    // A Belief can also come from a command that leaves no document and no pull request.
    if (isRead(documents) || isRead(pullRequests) || has(beliefs)) return done
    const waits = documents.waiting + pullRequests.waiting > 0
    const { isMissing, isHalted } = modelOf(models, ["provider"])
    if (waits && isMissing) return blocked(modelAction(ACTIONS.setModelKey, models)!)
    if (waits && (isHalted || process.areSourcesHalted())) return blocked(modelAction(ACTIONS.correctModel, models)!)
    if (waits || documents.running + pullRequests.running + pullRequests.paused > 0) return { state: "in_progress" as const, needs: [] }
    const retries = [...(documents.retryable > 0 ? [ACTIONS.retryDocuments] : []), ...(pullRequests.retryable > 0 ? [ACTIONS.retryPullRequests] : [])]
    if (retries.length > 0) return blocked(...retries, ACTIONS.addDocument)
    return open(ACTIONS.addDocument, repositories.connected > 0 ? ACTIONS.backfill : ACTIONS.addRepository)
  }

  function stepsOf(facts: Facts): Steps {
    const { intake, beliefs, repositories, hasGitHubToken } = facts
    const ingestion = ingestionStep(facts)
    // Everything was read and held nothing, so only more input helps.
    const afterReading = ingestion.state === "done" ? open(ACTIONS.addDocument, repositories.connected > 0 ? ACTIONS.backfill : ACTIONS.addRepository) : ingestion
    return {
      guidance: { ...guidanceStep(intake), documents: intake.documentCount, guidanceDocuments: intake.guidanceCount },
      repository: { ...repositoryStep(repositories, hasGitHubToken), repositories: repositories.total, connected: repositories.connected },
      ingestion: { ...ingestion, documents: countsOf(intake.documents), pullRequests: countsOf(intake.pullRequests) },
      knowledge: { ...(has(beliefs) ? done : afterReading), activeBeliefs: beliefs.active, retiredBeliefs: beliefs.retired },
    }
  }

  // One input is enough, because a team can have only documents or only code. What is known already counts too, so that no
  // earlier deployment has to hand anything in again.
  const hasInput = ({ intake, beliefs, repositories }: Facts) => intake.documentCount > 0 || repositories.connected > 0 || has(beliefs)

  function blockOf(facts: Facts, completion: Completion | null, { role }: Principal): CompletionBlock | null {
    if (completion) return "completed"
    if (role !== MemberRole.Admin) return "not_admin"
    return hasInput(facts) ? null : "no_input"
  }

  function viewOf(facts: Facts, completion: Completion | null, principal: Principal): WorkspaceSetup {
    const steps = stepsOf(facts)
    const completionBlock = blockOf(facts, completion, principal)
    return {
      completedAt: completion?.at ?? null,
      completedBy: completion?.by ?? null,
      steps,
      outstanding: Object.values(SetupStepId).filter(id => steps[id].state !== "done"),
      canComplete: completionBlock === null,
      completionBlock,
    }
  }

  async function onboardingOf(memberId: Id, acknowledgedAt: Timestamp | null): Promise<Onboarding> {
    const member = await people.find(memberId)
    const missing = member?.title ? [] : (["title"] as const)
    return { acknowledgedAt, isFirstVisit: acknowledgedAt === null, isProfileComplete: missing.length === 0, missingProfileFields: [...missing] }
  }

  const handlers: Omit<Handlers<typeof SETUP_OPERATIONS>, "getReadiness"> = {
    async getSetup({ principal }) {
      const [facts, completion] = await Promise.all([factsNow(), store.completion(workspaceId)])
      return viewOf(facts, completion, principal)
    },
    async completeSetup({ principal }) {
      if (principal.role !== MemberRole.Admin) throw new ApiError(ApiErrorCode.Forbidden, "Only an Admin can complete the setup")
      const [facts, earlier] = await Promise.all([factsNow(), store.completion(workspaceId)])
      if (blockOf(facts, earlier, principal) === "no_input") {
        throw new ApiError(ApiErrorCode.Conflict, "Add a document, or a repository that GitHub lets the server read, before the setup is completed")
      }
      const completion = earlier ?? (await store.complete(workspaceId, { at: now().toISOString(), by: principal.memberId }))
      return viewOf(facts, completion, principal)
    },
    getOnboarding: async ({ viewerId }) => onboardingOf(viewerId, await store.acknowledgement(viewerId)),
    acknowledgeOnboarding: async ({ viewerId }) => onboardingOf(viewerId, await store.acknowledge(viewerId, now().toISOString())),
  }
  return {
    handlers,
    welcome: (memberId: Id) => store.welcome(workspaceId, memberId),
    // For the readiness: the same view with the own welcome, and whether there is what a completion needs, which the view tells
    // only an Admin.
    async inspect(principal: Principal): Promise<{ setup: WorkspaceSetup; hasInput: boolean; acknowledgedAt: Timestamp | null }> {
      const [facts, completion, acknowledgedAt] = await Promise.all([factsNow(), store.completion(workspaceId), store.acknowledgement(principal.memberId)])
      return { setup: viewOf(facts, completion, principal), hasInput: hasInput(facts), acknowledgedAt }
    },
  }
}
