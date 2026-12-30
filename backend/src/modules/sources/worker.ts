import {
  type AdmissionResult,
  AdmissionStatus,
  type Id,
  type LifecycleManager,
  OperationError,
  OperationErrorCode,
  type OperationFailure,
  ReadStatus,
} from "@beliefloop/contracts"
import type { Clock } from "../../shared/clock"
import type { Log } from "../../shared/log"
import { type Admission, guardPaidWork, type PaidWork } from "../../shared/paid-work"
import type { Ingestion, Intake } from "../ingestion"
import { toOperationError } from "./collector"
import {
  AccessRefused,
  type ClaimedDelivery,
  DeliveryState,
  type DocumentSubject,
  type GitHubReader,
  type IntakeStore,
  type PullRequestSubject,
  RateLimited,
  type Settlement,
} from "./ports"
import { toSignal } from "./pull-request"

export type DeliveryPolicy = {
  attempts: number
  // Doubles with each attempt.
  retryDelayMs: number
  // How long a repository rests whose access was refused.
  accessRetryMs: number
  // Renewed while the delivery runs, which can take half an hour. It is how long a crash holds up a delivery, and how
  // long the database may be away before a second attempt can start beside the first.
  leaseMs: number
}

export type WorkerPorts = {
  store: IntakeStore
  github: GitHubReader
  ingestion: Pick<Ingestion, "pullRequest" | "text">
  lifecycle: Pick<LifecycleManager, "findCommit">
  clock: Clock
  log: Log
  policy: DeliveryPolicy
  paidWork: PaidWork
  // Changes with every change of the GitHub token.
  credentialVersion(): Promise<number>
  stop: AbortSignal
}

type Outcome = Exclude<DeliveryState, "pending">
// Null if another attempt owns the delivery now.
type Attempted = Settlement | null

// Takes one merged pull request or document version after another through its Provider. Each stands on its own, so one
// that fails does not hold up the others.
export function createWorker(ports: WorkerPorts) {
  const { store, github, ingestion, lifecycle, clock, log, policy, credentialVersion, stop } = ports
  const guard = guardPaidWork(ports.paidWork)
  const later = (ms: number) => new Date(clock.now().getTime() + ms)

  async function deliver<S>(delivery: ClaimedDelivery, intake: Intake<S>, signal: S): Promise<AdmissionResult | null> {
    if (!(await store.beginDelivery(delivery, await intake.taskIdOf(signal)))) return null
    return intake.deliver(signal, { stop })
  }

  // The first check costs no call to GitHub or a model. It finds the commit of an attempt that ended before its result
  // was stored, even if GitHub would now give a diff with other bytes.
  async function attempt(delivery: ClaimedDelivery, admission: Admission): Promise<Attempted> {
    const { operationId, attempts, subject } = delivery
    if (operationId && (await lifecycle.findCommit(operationId)).status === ReadStatus.Ok) return { state: DeliveryState.Admitted }
    if (attempts > policy.attempts) {
      const failure = delivery.failure ?? new OperationError(OperationErrorCode.BudgetExhausted, "Every attempt stopped without a result").toFailure()
      return { state: DeliveryState.Failed, failure }
    }
    const result = subject.type === "document" ? await deliverDocument(delivery, subject) : await deliverPullRequest(delivery, subject)
    return result && settlementOf(result, delivery, admission)
  }

  const deliverDocument = (delivery: ClaimedDelivery, { document, version, mediaType, coverage, text }: DocumentSubject) =>
    deliver(delivery, ingestion.text, { location: document, version: String(version), mediaType, coverage, content: text })

  async function deliverPullRequest(delivery: ClaimedDelivery, subject: PullRequestSubject) {
    const content = await github.readPullRequest(subject.repository, subject.number, stop)
    await store.recordRead(subject.repository, clock.now())
    return deliver(delivery, ingestion.pullRequest, toSignal(subject, content))
  }

  function settlementOf(result: AdmissionResult, delivery: ClaimedDelivery, admission: Admission): Settlement {
    if (result.status === AdmissionStatus.Admitted) return { state: DeliveryState.Admitted }
    if (result.status === AdmissionStatus.Empty) return { state: DeliveryState.Empty }
    if (result.status === AdmissionStatus.Failed) return afterFailure(result.failure, delivery, admission)
    const message = `Lifecycle rejected the admission: ${result.rejection.status}`
    return { state: DeliveryState.Failed, failure: { code: OperationErrorCode.InvalidInput, message, retryable: false } }
  }

  function afterFailure(failure: OperationFailure, { attempts, failure: lastFailure }: ClaimedDelivery, admission: Admission): Settlement {
    const { Pending, Failed } = DeliveryState
    if (failure.code === OperationErrorCode.Cancelled && stop.aborted) return giveBack(lastFailure)
    // Nothing was admitted, and the version or pull request is as good as before. It waits for the release.
    if (failure.code === OperationErrorCode.Paused) return giveBack(lastFailure)
    // The configuration is at fault, such as a missing model key, so every other delivery would fail too. Everything waits
    // until the configuration changes.
    if (failure.code === OperationErrorCode.Misconfigured) {
      if (guard.halt(admission)) log("deliveries_halted", { code: failure.code, reason: failure.message })
      return giveBack(failure)
    }
    if (!failure.retryable || attempts >= policy.attempts) return { state: Failed, failure }
    return { state: Pending, claimableAt: later(policy.retryDelayMs * 2 ** (attempts - 1)), failure, countsAttempt: true }
  }

  const giveBack = (failure: OperationFailure | null): Settlement => ({
    state: DeliveryState.Pending,
    claimableAt: clock.now(),
    failure,
    countsAttempt: false,
  })

  // A rate limit or lost access says nothing about the pull request. Its repository rests, and the attempt does not count.
  async function rest(delivery: ClaimedDelivery, { repository }: PullRequestSubject, error: OperationError, admission: Admission): Promise<Settlement> {
    const now = clock.now()
    if (error instanceof RateLimited) {
      await store.pause(repository, { until: error.resumeAt, failure: error.toFailure(), now })
      return giveBack(delivery.failure)
    }
    if (error instanceof AccessRefused) {
      const until = later(policy.accessRetryMs)
      await store.pause(repository, { until, access: error.status, failure: error.toFailure(), now })
      return giveBack(delivery.failure)
    }
    return afterFailure(error.toFailure(), delivery, admission)
  }

  async function settle(delivery: ClaimedDelivery, admission: Admission): Promise<Attempted> {
    const { subject } = delivery
    const askedWith = subject.type === "document" ? null : await credentialVersion()
    // Another token was stored since, so a refusal may say nothing about it.
    const isOutdated = async () => (await credentialVersion()) !== askedWith
    try {
      return await attempt(delivery, admission)
    } catch (thrown) {
      const error = toOperationError(thrown)
      if (subject.type === "document") return afterFailure(error.toFailure(), delivery, admission)
      if (!(error instanceof AccessRefused)) return rest(delivery, subject, error, admission)
      // The pull request can be out of reach alone, or together with its repository.
      const refusal = await github.checkAccess(subject.repository, stop).then(() => null, toOperationError)
      if (refusal) {
        const settlement = await rest(delivery, subject, refusal, admission)
        // Only after the pause is written: a change that comes later than this look ends the pause itself.
        if (refusal instanceof AccessRefused && (await isOutdated())) await store.forgetRefusals(clock.now())
        return settlement
      }
      if (await isOutdated()) return giveBack(delivery.failure)
      const message = `GitHub gives no access to pull request ${subject.number}, although it does to the repository`
      return { state: DeliveryState.Failed, failure: { code: OperationErrorCode.InvalidInput, message, retryable: false } }
    }
  }

  // Keeps the claim until the returned function is called. A renewal that fails is made up for by the next one.
  function keepClaim(delivery: ClaimedDelivery): () => void {
    let callOff = () => {}
    const renewLater = () => {
      callOff = clock.after(policy.leaseMs / 4, () => {
        store.renewDelivery(delivery, later(policy.leaseMs)).catch(() => {})
        renewLater()
      })
    }
    renewLater()
    return () => callOff()
  }

  return {
    isHalted: guard.isHalted,
    isPaused: guard.isPaused,

    // Works until nothing can be claimed, or until paid calls are paused or cannot succeed. Calls `onSettled` for each delivery that is over.
    async work(onSettled: (state: Outcome, id: Id) => void = () => {}): Promise<void> {
      while (!stop.aborted) {
        const admission = await guard.admit()
        if (!admission) return
        const delivery = await store.claimDelivery({ now: clock.now(), leaseEnd: later(policy.leaseMs) })
        if (!delivery) return
        const { id, attempts } = delivery
        const release = keepClaim(delivery)
        const settlement = await settle(delivery, admission).finally(release)
        // If this write is lost, the lease runs out and the next attempt finds the commit.
        const owned = settlement !== null && (await store.settleDelivery(delivery, settlement, clock.now()))
        const code = settlement && "failure" in settlement ? settlement.failure?.code : undefined
        log(owned ? "delivery_settled" : "delivery_claim_lost", { id, attempt: attempts, state: settlement?.state, code })
        if (owned && settlement.state !== DeliveryState.Pending) onSettled(settlement.state, id)
      }
    },
  }
}
