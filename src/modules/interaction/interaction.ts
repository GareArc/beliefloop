import { z } from "zod"
import {
  ActorKind,
  type ActorRef,
  type AdmissionResult,
  AdmissionStatus,
  type Approved,
  type Belief,
  beliefKey,
  type BeliefRef,
  type CanonicalReader,
  Decision,
  DiscussionTurn,
  type HumanSignal,
  Id,
  isCurrent,
  type OpenTicketReader,
  OperationError,
  OperationErrorCode,
  type OperationFailure,
  type ReadOutcome,
  ReadStatus,
  Resolution,
  type ResolutionIntake,
  resolutionSignal,
  Text,
  Ticket,
  ticketContent,
  type TicketPublisher,
  type TicketReader,
  type TicketRecord,
  Timestamp,
  type ValueOf,
} from "../../../contracts"
import type { Clock } from "../../shared/clock"
import type { RankedRows } from "../../shared/ranked"
import { type Admission, guardPaidWork, type PaidWork, UNSUPERVISED } from "../../shared/paid-work"
import {
  type FindingCounts,
  type FindingFilters,
  FindingOrder,
  type FindingPage,
  type FindingQuery,
  type FindingSearch,
  type Handoff,
  type HandoffRecord,
  type HandoffState,
  type InteractionStore,
  type StoredFinding,
  type TaggedFinding,
} from "./ports"

export type InteractionPorts = {
  store: InteractionStore
  beliefs: Pick<CanonicalReader, "get">
  // The Human Provider. A delivery of the same signal never commits twice. An abort of `stop` ends it as cancelled.
  deliver(signal: HumanSignal, options: { causes: Id[]; stop?: AbortSignal }): Promise<AdmissionResult>
  clock: Clock
  // Binds the Tags of a new Ticket and returns their IDs. Without it every Ticket has none.
  tagsOf?: (approved: Approved) => Promise<Id[]>
  // How often a retryable failure is tried in all before a person has to ask again, and the first delay, which doubles.
  attempts: number
  retryDelayMs: number
  // How long a handoff stays with a process that has died. A living one renews its lease three times in this span, so it
  // has to be long enough for a slow database call or two.
  leaseMs: number
  paidWork?: PaidWork
}

export type FindingListFilter = Partial<FindingQuery>

// One Belief that a finding or its discussion cites. `belief` is the exact revision that was cited and never changes.
// `current` is the head of the same Belief today, so a retirement shows its reason and its replacement there. Both are
// null if the reference leads nowhere.
export type CitedBelief = { ref: BeliefRef; isActive: boolean; belief: Belief | null; current: Belief | null }
export type FindingDetail = StoredFinding & { cited: CitedBelief[] }

export type CommentInput = { personId: Id; text: string; mentions?: Id[]; references?: BeliefRef[] }

export const CommentStatus = { Added: "added", Closed: "closed", NotFound: "not_found" } as const
export type CommentStatus = ValueOf<typeof CommentStatus>
export type CommentResult =
  | { status: typeof CommentStatus.Added; turn: DiscussionTurn }
  | { status: typeof CommentStatus.Closed | typeof CommentStatus.NotFound }

export const ResolveStatus = { Resolved: "resolved", AlreadyResolved: "already_resolved", NotFound: "not_found" } as const
export type ResolveStatus = ValueOf<typeof ResolveStatus>
// `already_resolved` means that another resolution came first and stands. The one that stands is returned.
export type ResolveResult =
  | { status: typeof ResolveStatus.Resolved | typeof ResolveStatus.AlreadyResolved; resolution: Resolution }
  | { status: typeof ResolveStatus.NotFound }

// M6. Input that breaks a contract rejects with `invalid_input`. The identity of a person comes from trusted wiring.
export type Interaction = TicketPublisher &
  TicketReader &
  OpenTicketReader & {
    // The published Tickets of many judgments at once. Those of one judgment stand together, in output order.
    findByOperations(operationIds: Id[]): Promise<TicketRecord[]>
    // Newest first unless `order` says otherwise.
    list(filter?: FindingListFilter): Promise<FindingPage>
    // The first ones for a list that mixes them with other records, and how many there are.
    search(query: FindingSearch): Promise<RankedRows>
    count(filters?: FindingFilters): Promise<FindingCounts>
    // The Tickets that are about any of these exact Beliefs, rest on one as a premise or cite one of these captures
    // directly, the oldest first.
    citing(beliefs: BeliefRef[], sourceIds?: Id[]): Promise<Id[]>
    // For the topic catalog: the Tickets, open and resolved, that carry one of these Tags, or any Tag for null. Without a
    // person none is unread.
    tagged(tagIds: Id[] | null, personId?: Id): Promise<TaggedFinding[]>
    // One Ticket with its discussion, its resolution, the state of its processing and what became of the cited Beliefs.
    inspect(ticketId: Id, personId?: Id): Promise<ReadOutcome<FindingDetail>>
    // The people whom any discussion or resolution names: speakers, mentioned ones and resolvers, each once.
    participants(): Promise<Id[]>
    // Personal. Changes neither the finding nor cognition. Returns the Tickets among these that exist.
    setRead(ticketIds: Id[], personId: Id, isRead: boolean): Promise<Id[]>
    comment(ticketId: Id, input: CommentInput): Promise<CommentResult>
    // Ends the discussion for good. The same resolution submitted again gets the stored one.
    resolve(ticketId: Id, input: { personId: Id; conclusion: string }): Promise<ResolveResult>
    // Hands every resolution that is due to the Human Provider, one after another, and returns what became of each. Nothing
    // is handed over while paid calls are paused.
    // Several processes may call it at once.
    // A stop gives the present one back.
    processResolutions(stop?: AbortSignal): Promise<ResolutionIntake[]>
    // Whether a wrong or missing model configuration holds up the handover in this process, until it changes. What waits
    // stays pending.
    isHalted(): boolean
    // How far the handover of the resolutions got, the last resolved first.
    handoffs(query: { state?: HandoffState; ticketId?: Id; limit: number }): Promise<HandoffRecord[]>
    // Makes a failed or rejected handoff due again, with the identical snapshot. Every other one stays as it is.
    // Not found if the Ticket has no resolution.
    retry(ticketId: Id): Promise<ReadOutcome<ResolutionIntake>>
  }

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const filters = {
  ids: z.array(Id).optional(),
  personId: Id.optional(),
  unread: z.boolean().optional(),
  delivery: Ticket.shape.delivery.optional(),
  classification: Ticket.shape.classification.optional(),
  resolved: z.boolean().optional(),
  proposer: z.enum(ActorKind).optional(),
  admission: z.array(z.enum(AdmissionStatus).nullable()).optional(),
  text: Text.optional(),
  anyOf: z.array(Id).optional(),
  noneOf: z.array(Id).optional(),
  participant: Id.optional(),
  from: Timestamp.optional(),
  to: Timestamp.optional(),
}
const namesReader = ({ unread, personId }: FindingFilters) => unread === undefined || personId !== undefined
const nobodyReads = { path: ["unread"], error: "needs the person whose read state it is about" }
const FiltersInput = z.strictObject(filters).refine(namesReader, nobodyReads)
const QueryInput = z
  .strictObject({
    ...filters,
    order: z.enum(FindingOrder).default(FindingOrder.Newest),
    limit: z.int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    offset: z.int().nonnegative().default(0),
  })
  .refine(namesReader, nobodyReads)

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw invalid(z.prettifyError(parsed.error))
  return parsed.data
}

const silentEnd = (): AdmissionResult => {
  const message = "No attempt is left, and the last one stopped without a result"
  return { status: AdmissionStatus.Failed, failure: new OperationError(OperationErrorCode.BudgetExhausted, message).toFailure() }
}

const person = (id: Id): ActorRef => ({ kind: ActorKind.Human, id })

const uniqueRefs = (refs: BeliefRef[]) => [...new Map(refs.map(ref => [beliefKey(ref), ref])).values()]

const outcome = <T>(value: T | null): ReadOutcome<T> =>
  value === null ? { status: ReadStatus.NotFound } : { status: ReadStatus.Ok, value }

function approvedContent(approved: Approved) {
  const { disposition } = approved.approval
  try {
    const content = ticketContent(approved)
    const reviewed = disposition.decision === Decision.Recheck ? [] : disposition.basis.premise_refs
    return { content, premises: uniqueRefs([...content.basis.premise_refs, content.target, ...reviewed]) }
  } catch (error) {
    if (error instanceof RangeError) throw invalid(error.message)
    throw error
  }
}

// The database refuses text that breaks the rule for Text, and then the outcome would never be stored.
const recordable = (failure: OperationFailure): OperationFailure =>
  Text.safeParse(failure.message).success ? failure : { ...failure, message: failure.code }

export function createInteraction(ports: InteractionPorts): Interaction {
  const { store, beliefs, deliver, clock, tagsOf = async () => [], attempts, retryDelayMs, leaseMs, paidWork = UNSUPERVISED } = ports

  // A wrong or missing model key fails every handoff in the same way, so this process claims none until the configuration
  // changes.
  const guard = guardPaidWork(paidWork)

  // The clocks of two processes can differ, so a time is never earlier than what already stands in the Ticket.
  const timeAfter = (ticket: Ticket, discussion: DiscussionTurn[]): Timestamp => {
    const last = discussion.at(-1)?.createdAt ?? ticket.publishedAt
    const now = clock.now().toISOString()
    return now > last ? now : last
  }

  async function inspectCited(ref: BeliefRef): Promise<CitedBelief> {
    const read = await beliefs.get(ref)
    if (read.status !== ReadStatus.Ok) return { ref, isActive: false, belief: null, current: null }
    const { belief, head } = read.value
    const latest = await beliefs.get(head)
    return { ref, isActive: isCurrent(read.value), belief, current: latest.status === ReadStatus.Ok ? latest.value.belief : null }
  }

  // Keeps the claim while `work` runs, so that a short lease is enough for a long extraction. After a stop the lease runs
  // out, because the process may end before the work does.
  async function whileHolding<T>(handoff: Handoff, work: () => Promise<T>, stop?: AbortSignal): Promise<T> {
    let callOff = () => {}
    const renewLater = () => {
      callOff = clock.after(leaseMs / 3, () => {
        if (stop?.aborted) return
        // If one renewal fails, the next one still comes in time.
        store.renew(handoff, new Date(clock.now().getTime() + leaseMs)).catch(() => {})
        renewLater()
      })
    }
    renewLater()
    try {
      return await work()
    } finally {
      callOff()
    }
  }

  // Null if it is tried again on its own, or if another process has taken the handoff over.
  async function settle(handoff: Handoff, result: AdmissionResult, admission: Admission, stop?: AbortSignal): Promise<AdmissionResult | null> {
    if (result.status === AdmissionStatus.Failed) {
      const failure = recordable(result.failure)
      // Nothing was admitted, and nobody is to blame. It waits for the release with its snapshot as it is.
      if (failure.code === OperationErrorCode.Paused) {
        await store.settle(handoff, { claimableAt: clock.now(), countsAttempt: false })
        return null
      }
      const isStopped = failure.code === OperationErrorCode.Cancelled && stop?.aborted
      const isMisconfigured = failure.code === OperationErrorCode.Misconfigured
      if (isMisconfigured) guard.halt(admission)
      if (isStopped || isMisconfigured) {
        await store.settle(handoff, { lastFailure: failure, claimableAt: clock.now(), countsAttempt: false })
        return null
      }
      if (failure.retryable && handoff.attempts < attempts) {
        const delay = retryDelayMs * 2 ** (handoff.attempts - 1)
        await store.settle(handoff, { lastFailure: failure, claimableAt: new Date(clock.now().getTime() + delay), countsAttempt: true })
        return null
      }
      result = { ...result, failure }
    }
    return (await store.settle(handoff, { admission: result, settledAt: clock.now() })) ? result : null
  }

  return {
    async publish(approved) {
      const { content, premises } = approvedContent(approved)
      const ticket = parse(Ticket, {
        id: `ticket-${crypto.randomUUID()}`,
        ...content,
        tags: await tagsOf(approved),
        publishedAt: clock.now().toISOString(),
      })
      return store.publish(ticket, premises)
    },

    async get(ticketId) {
      const found = await store.find(ticketId)
      return outcome(found && { ticket: found.ticket, resolution: found.resolution, intake: found.intake })
    },
    findByOperation: operationId => store.findByOperations([operationId]),
    findByOperations: operationIds => store.findByOperations(operationIds),

    list: async (filter = {}) => store.list(parse<FindingQuery>(QueryInput, filter)),
    search: query => store.search(query),
    count: async (filter = {}) => store.count(parse<FindingFilters>(FiltersInput, filter)),
    citing: (beliefs, sourceIds = []) => store.citing(beliefs, sourceIds),
    tagged: (tagIds, personId) => store.tagged(tagIds, personId),
    findOpen: (beliefs, limit) => store.findOpen(beliefs, limit),

    async inspect(ticketId, personId) {
      const found = await store.find(ticketId, personId)
      if (!found) return { status: ReadStatus.NotFound }
      const { ticket, discussion } = found
      const refs = [ticket.target, ...ticket.basis.premise_refs, ...discussion.flatMap(({ references = [] }) => references)]
      return { status: ReadStatus.Ok, value: { ...found, cited: await Promise.all(uniqueRefs(refs).map(inspectCited)) } }
    },

    participants: () => store.participants(),
    setRead: async (ticketIds, personId, isRead) => store.setRead(ticketIds, parse(Id, personId), isRead),

    async comment(ticketId, { personId, text, mentions, references }) {
      const contribution = parse(DiscussionTurn.omit({ createdAt: true }), {
        speaker: person(personId),
        text,
        ...(mentions && { mentions: mentions.map(person) }),
        ...(references && { references }),
      })
      for (const ref of uniqueRefs(references ?? [])) {
        if ((await beliefs.get(ref)).status !== ReadStatus.Ok) throw invalid(`There is no Belief ${beliefKey(ref)}`)
      }
      const result = await store.discuss<CommentResult>(ticketId, async ({ ticket, resolution, discussion, add }) => {
        if (resolution) return { status: CommentStatus.Closed }
        const turn = { ...contribution, createdAt: timeAfter(ticket, discussion) }
        await add(turn)
        return { status: CommentStatus.Added, turn }
      })
      return result ?? { status: CommentStatus.NotFound }
    },

    async resolve(ticketId, { personId, conclusion }) {
      const resolver = person(parse(Id, personId))
      const confirmed = parse(Text, conclusion)
      const result = await store.discuss<ResolveResult>(ticketId, async ({ ticket, resolution: stored, discussion, close }) => {
        if (stored) {
          const isSame = stored.resolver.id === resolver.id && stored.conclusion === confirmed
          return { status: isSame ? ResolveStatus.Resolved : ResolveStatus.AlreadyResolved, resolution: stored }
        }
        const resolvedAt = timeAfter(ticket, discussion)
        const resolution = parse(Resolution, { ticketId, resolver, conclusion: confirmed, discussion, resolvedAt })
        await close(resolution)
        return { status: ResolveStatus.Resolved, resolution }
      })
      return result ?? { status: ResolveStatus.NotFound }
    },

    async processResolutions(stop) {
      const processed: ResolutionIntake[] = []
      while (!stop?.aborted) {
        const admission = await guard.admit()
        if (!admission) break
        const now = clock.now()
        const handoff = await store.claim({ now, leaseEnd: new Date(now.getTime() + leaseMs) })
        if (!handoff) break
        const { ticket, resolution } = handoff
        const signal = resolutionSignal(ticket, resolution)
        // If this process dies after the admission and before the outcome is stored, the next attempt delivers the same
        // signal, and the Provider finds the commit without asking a model.
        // One attempt more than allowed can still find that commit. After that, a handoff that ends its process every time
        // would be paid for forever, so it waits for a person like any other failure.
        const result =
          handoff.attempts > attempts + 1
            ? silentEnd()
            : await whileHolding(handoff, () => deliver(signal, { causes: [ticket.candidate.operationId], stop }), stop)
        processed.push({ ticketId: ticket.id, admission: await settle(handoff, result, admission, stop) })
      }
      return processed
    },

    isHalted: guard.isHalted,
    handoffs: query => store.handoffs({ ...query, now: clock.now() }),
    async retry(ticketId) {
      await store.restart(ticketId, clock.now())
      return outcome((await store.find(ticketId))?.intake ?? null)
    },
  }
}
