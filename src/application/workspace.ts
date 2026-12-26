import {
  type AdmissionResult,
  AdmissionStatus,
  beliefKey,
  type BeliefRef,
  type CanonicalReader,
  type Id,
  OperationErrorCode,
  type OperationFailure,
  ReadStatus,
  type SourceRef,
  type Timestamp,
} from "../../contracts"
import {
  ApiError,
  ApiErrorCode,
  type Authentication,
  type CitedBeliefView,
  displayId,
  DisplayKind,
  type ExecutionMode,
  type FindingCounts,
  FindingSort,
  FindingStatus,
  type HandlerInput,
  type Handlers,
  PERMISSIONS,
  ProcessingState,
  type ProcessingView,
  type TicketDetail,
  type WORKSPACE_OPERATIONS,
} from "../../contracts/http"
import {
  type CitedBelief,
  CommentStatus,
  type FindingDetail,
  type FindingFilters,
  FindingOrder,
  type Interaction,
  ResolveStatus,
} from "../modules/interaction"
import type { Clock } from "../shared/clock"
import { shownFailure } from "./failures"
import { admissionsOf, processingStateOf, summariesOf, type TopicNames } from "./findings"
import type { People } from "./people"

export type WorkspacePorts = {
  // As it is called at this moment.
  workspace(): Promise<{ id: Id; name: string }>
  people: People
  interaction: Interaction
  topics: TopicNames
  canonical: Pick<CanonicalReader, "get" | "readSource">
  clock: Clock
  // Whether this process computes or replays, with a note for the reader.
  session: { mode: ExecutionMode; note: string | null }
  authentication: Authentication
  // When the shared setup was done and when this member acknowledged the welcome.
  welcome(memberId: Id): Promise<{ setupCompletedAt: Timestamp | null; onboardedAt: Timestamp | null }>
}

type FilterQuery = HandlerInput<(typeof WORKSPACE_OPERATIONS)["countFindings"]>["query"]
type Role = CitedBeliefView["roles"][number]

const POLL_SECONDS = 10

const noTicket = () => new ApiError(ApiErrorCode.NotFound, "There is no such Ticket")

function lastFailureOf(admission: AdmissionResult | null, earlier: OperationFailure | null): OperationFailure | null {
  if (admission?.status === AdmissionStatus.Rejected) {
    const message = `Lifecycle rejected the admission: ${admission.rejection.status}`
    return { code: OperationErrorCode.InvalidInput, message, retryable: false }
  }
  return shownFailure(admission?.status === AdmissionStatus.Failed ? admission.failure : earlier)
}

const rolesOf = ({ ticket, discussion }: FindingDetail, ref: BeliefRef): Role[] => {
  const isCited = (refs: BeliefRef[]) => refs.some(cited => beliefKey(cited) === beliefKey(ref))
  const roles: [Role, BeliefRef[]][] = [
    ["target", [ticket.target]],
    ["premise", ticket.basis.premise_refs],
    ["discussion", discussion.flatMap(({ references = [] }) => references)],
  ]
  return roles.filter(([, refs]) => isCited(refs)).map(([role]) => role)
}

const ORDER_OF: Record<FindingSort, FindingOrder> = {
  [FindingSort.Newest]: FindingOrder.Newest,
  [FindingSort.Oldest]: FindingOrder.Oldest,
  [FindingSort.LastResolved]: FindingOrder.LastResolved,
}

const HALTED: OperationFailure = {
  code: OperationErrorCode.Misconfigured,
  message: "The model configuration is wrong or incomplete. The conclusion waits until it is corrected and the application restarted",
  retryable: false,
}

export function createWorkspaceHandlers(ports: WorkspacePorts): Handlers<typeof WORKSPACE_OPERATIONS> {
  const { workspace, people, interaction, topics, canonical, clock, session, authentication } = ports

  // Only an active account can be mentioned.
  async function requireMentionable(ids: Id[]): Promise<void> {
    for (const id of ids) {
      if (!(await people.find(id))?.isActive) throw new ApiError(ApiErrorCode.InvalidInput, `There is no active member ${id}`)
    }
  }
  // Earlier records can name somebody who has no account, or a disabled one.
  async function requireKnown(id: Id): Promise<void> {
    if (await people.find(id)) return
    const { historical } = await people.directory()
    if (!historical.some(person => person.id === id)) throw new ApiError(ApiErrorCode.InvalidInput, `There is no member ${id}`)
  }

  // The list and the counts both go through here. Null if nothing can match, because the Topic is not active. Nobody
  // learns whether a pending one exists.
  async function filtersOf({ topic, untagged, participant, status, processing, ...same }: FilterQuery, viewerId: Id): Promise<FindingFilters | null> {
    if (participant !== undefined) await requireKnown(participant)
    const filters: FindingFilters = { ...same, participant, personId: viewerId }
    if (status) filters.resolved = status === FindingStatus.Resolved
    if (processing) filters.admission = admissionsOf(processing)
    if (untagged !== undefined) filters[untagged ? "noneOf" : "anyOf"] = await topics.activeIds()
    if (topic !== undefined) {
      if ((await topics.activeOf([topic])).length === 0) return null
      filters.anyOf = [topic]
    }
    return filters
  }

  async function locate(ref: SourceRef): Promise<CitedBeliefView["sources"][number]> {
    const read = await canonical.readSource({ source_id: ref.source_id }, { maxBytes: 0 })
    const location = read.status === ReadStatus.Ok ? read.value.source.origin.location : null
    return { ref, displayId: displayId(DisplayKind.Source, ref.source_id), location }
  }

  const citedView = async (detail: FindingDetail, { ref, belief, isActive, current }: CitedBelief): Promise<CitedBeliefView> => ({
    ref,
    displayId: displayId(DisplayKind.Belief, ref.belief_id),
    roles: rolesOf(detail, ref),
    belief,
    isActive,
    current,
    sources: await Promise.all((belief?.basis.source_refs ?? []).map(locate)),
  })

  async function processingOf({ intake, processing }: FindingDetail): Promise<ProcessingView> {
    const { attempts, lastFailure, nextAttemptAt } = processing!
    const { admission } = intake!
    const state = processingStateOf(intake!)
    const admitted = admission?.status === AdmissionStatus.Admitted ? admission : null
    // Without a usable model configuration this process tries nothing until it is started again.
    const isWaiting = state === ProcessingState.Pending && interaction.isHalted()
    const created = admitted?.commit.changes.filter(({ before }) => before === null) ?? []
    return {
      state,
      attempts,
      lastFailure: isWaiting ? HALTED : lastFailureOf(admission, lastFailure),
      nextAttemptAt: isWaiting ? null : nextAttemptAt,
      canRetry: state === ProcessingState.Failed,
      beliefs: await Promise.all(
        created.map(async ({ after: ref }) => {
          const read = await canonical.get(ref)
          return { ref, displayId: displayId(DisplayKind.Belief, ref.belief_id), belief: read.status === ReadStatus.Ok ? read.value.belief : null }
        }),
      ),
      sources: admitted?.sources ?? [],
    }
  }

  async function detailOf(ticketId: Id, viewerId: Id): Promise<TicketDetail> {
    const found = await interaction.inspect(ticketId, viewerId)
    if (found.status !== ReadStatus.Ok) throw noTicket()
    const detail = found.value
    const { ticket, resolution, discussion } = detail
    const { operationId } = ticket.candidate
    const [[finding], cited, processing] = await Promise.all([
      summariesOf([detail], topics),
      Promise.all(detail.cited.map(belief => citedView(detail, belief))),
      resolution && processingOf(detail),
    ])
    return {
      finding: finding!,
      reason: ticket.reason,
      judgment: { operationId, displayId: displayId(DisplayKind.Judgment, operationId) },
      target: ticket.target,
      premises: ticket.basis.premise_refs,
      sources: ticket.basis.source_refs,
      cited,
      discussion,
      resolution:
        resolution && { resolver: resolution.resolver, conclusion: resolution.conclusion, resolvedAt: resolution.resolvedAt, processing: processing! },
      canComment: !resolution,
    }
  }

  return {
    async getSession({ principal }) {
      const member = await people.find(principal.memberId)
      if (!member) throw new ApiError(ApiErrorCode.Unauthenticated, "Sign in to continue")
      return {
        mode: session.mode,
        modeNote: session.note,
        authentication,
        workspace: await workspace(),
        member,
        permissions: [...PERMISSIONS[principal.role]],
        expiresAt: principal.expiresAt,
        ...(await ports.welcome(member.id)),
        features: { switchWorkspace: false, signOut: true, push: false },
        pollSeconds: POLL_SECONDS,
        serverTime: clock.now().toISOString(),
      }
    },

    async listFindings({ query: { sort, limit, offset, ...query }, viewerId }) {
      const filters = await filtersOf(query, viewerId)
      const { findings, total } = filters ? await interaction.list({ ...filters, order: ORDER_OF[sort], limit, offset }) : { findings: [], total: 0 }
      return { items: await summariesOf(findings, topics), total, limit, offset }
    },
    async countFindings({ query, viewerId }): Promise<FindingCounts> {
      const filters = await filtersOf(query, viewerId)
      if (!filters) return { total: 0, unread: 0, priority: 0, priorityUnread: 0, open: 0, resolved: 0, difference: 0, openQuestion: 0 }
      const { total, unread, priority, priorityUnread, resolved, difference } = await interaction.count(filters)
      return {
        total,
        unread: unread!,
        priority,
        priorityUnread: priorityUnread!,
        open: total - resolved,
        resolved,
        difference,
        openQuestion: total - difference,
      }
    },
    markFindings: async ({ body: { ticketIds, read }, viewerId }) => ({ marked: await interaction.setRead(ticketIds, viewerId, read) }),

    getTicket: ({ params: { ticketId }, viewerId }) => detailOf(ticketId, viewerId),

    async addComment({ params: { ticketId }, body: { text, mentions, references }, viewerId }) {
      await requireMentionable(mentions)
      const { status } = await interaction.comment(ticketId, {
        personId: viewerId,
        text,
        ...(mentions.length > 0 && { mentions: [...new Set(mentions)] }),
        ...(references.length > 0 && { references }),
      })
      if (status === CommentStatus.NotFound) throw noTicket()
      if (status === CommentStatus.Closed) throw new ApiError(ApiErrorCode.Conflict, "The Ticket is resolved, so its discussion is closed")
      return detailOf(ticketId, viewerId)
    },

    async resolveTicket({ params: { ticketId }, body: { conclusion }, viewerId }) {
      const { status } = await interaction.resolve(ticketId, { personId: viewerId, conclusion })
      if (status === ResolveStatus.NotFound) throw noTicket()
      if (status === ResolveStatus.AlreadyResolved) throw new ApiError(ApiErrorCode.Conflict, "The Ticket already has another resolution, which stands")
      return detailOf(ticketId, viewerId)
    },

    async retryResolution({ params: { ticketId }, viewerId }) {
      const { status } = await interaction.retry(ticketId)
      const detail = await detailOf(ticketId, viewerId)
      if (status === ReadStatus.NotFound) throw new ApiError(ApiErrorCode.Conflict, "The Ticket has no resolution yet")
      return detail
    },
  }
}
