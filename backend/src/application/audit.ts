import { type Id, OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, type AUDIT_OPERATIONS, type AuditEvent as AuditEventView, type Handlers, type Principal } from "@beliefloop/contracts/http"
import { type Audit, AuditAction, type AuditConclusion, type AuditEntry, type AuditEvent, type AuditFailure, type AuditReader, AuditTarget } from "../modules/audit"
import type { Groups } from "../modules/members"
import type { SignInChanges } from "../modules/sign-in"
import { type DeliveryKey, type Document, parsePullRequestUrl, type PullRequestKey, type Sources, StateConflict } from "../modules/sources"

// What an Admin or an operator does outside of the settings, and how it stands in the audit log (#123). A member, a session,
// a pause and a setup code are recorded by their owners, in the transaction of the change itself.

// Somebody has to ask for something else, or change something, before it can work. Everything else broke off.
const REFUSED: Partial<Record<OperationErrorCode, ApiErrorCode>> = {
  [OperationErrorCode.InvalidInput]: ApiErrorCode.InvalidInput,
  [OperationErrorCode.Forbidden]: ApiErrorCode.Forbidden,
  [OperationErrorCode.UnsupportedCapability]: ApiErrorCode.Unsupported,
}
const BROKEN_OFF = new Set<ApiErrorCode>([ApiErrorCode.Internal, ApiErrorCode.Unavailable])

export function explain(error: unknown): AuditFailure {
  if (error instanceof ApiError) return { outcome: BROKEN_OFF.has(error.code) ? "failed" : "refused", reason: error.code }
  if (error instanceof StateConflict) return { outcome: "refused", reason: ApiErrorCode.Conflict }
  if (!(error instanceof OperationError)) return { outcome: "failed", reason: ApiErrorCode.Internal }
  const reason = REFUSED[error.code]
  return reason ? { outcome: "refused", reason } : { outcome: "failed", reason: error.code }
}

type Input = { principal: Principal; params: any; body: any }
type Described = Omit<AuditEntry, "actor">
// `before` is read first, so that a repeated request can say that it changed nothing.
type Rule = { of(input: Input): Described; before?(input: Input): Promise<unknown>; conclude?(result: any, before: any, input: Input): AuditConclusion }
type Rules<T> = { [K in keyof T]?: Rule }

// One after another for each key, in the order in which they came.
function createTurns() {
  const last = new Map<string, Promise<unknown>>()
  return async <R>(key: string, work: () => Promise<R>): Promise<R> => {
    const turn = (last.get(key) ?? Promise.resolve()).then(work, work)
    last.set(key, turn)
    try {
      return await turn
    } finally {
      if (last.get(key) === turn) last.delete(key)
    }
  }
}

// Wraps the handlers that have a rule. Without its record such a request does nothing. Requests about one target take turns
// in this process, because of two that ask for the same at once only the first changes it. Two processes can still both
// record `applied` then.
export function audited<T extends object>(audit: Audit, handlers: T, rules: Rules<T>): T {
  const inTurn = createTurns()
  const wrapped = Object.entries<Rule | undefined>(rules).map(([name, rule]) => {
    const handler = handlers[name as keyof T] as (input: Input) => Promise<unknown>
    return [
      name,
      async (input: Input) => {
        // A check of a change stores nothing.
        if (input.body?.validateOnly) return handler(input)
        const entry: AuditEntry = { ...rule!.of(input), actor: { kind: "member", memberId: input.principal.memberId } }
        const { before, conclude } = rule!
        if (!before) return audit.attempt(entry, () => handler(input), result => conclude?.(result, undefined, input) ?? {})
        return inTurn(JSON.stringify(entry.target), async () => {
          const known = await before(input)
          return audit.attempt(entry, () => handler(input), result => conclude?.(result, known, input) ?? {})
        })
      },
    ]
  })
  return { ...handlers, ...Object.fromEntries(wrapped) }
}

const endedAs = (isSo: boolean | undefined) => ({ outcome: isSo ? "unchanged" : "applied" }) as const
// A repository that is there can still get a period, or the sync that was asked for.
const addedAs = (before: { continuousSync: boolean } | null, continuousSync: boolean, hasPeriod: boolean) => endedAs(before !== null && !hasPeriod && (before.continuousSync || !continuousSync))

// Only what is read although its repository is disabled can still be held by disabling it again.
const holds = async (sources: Pick<Sources, "repository" | "pullRequests">, name: string) => {
  const known = await sources.repository(name)
  return known !== null && (known.enabled || (await sources.pullRequests(name)).some(({ runsWhileDisabled }) => runsWhileDisabled))
}
// An import releases one that is held, so it can change one that is known.
const isReleased = async (sources: Pick<Sources, "pullRequests">, { repository, number }: PullRequestKey) => (await sources.pullRequests(repository, { number }))[0]?.runsWhileDisabled ?? false

const repositoryTarget = (name: string) => ({ kind: AuditTarget.Repository, id: name.toLowerCase() })
const documentTarget = (name: string) => ({ kind: AuditTarget.Document, id: name })
// The names in the address, and nothing else of what was sent. Null if it is no address of a pull request.
function pullRequestTarget(url: string) {
  try {
    const { repository, number } = parsePullRequestUrl(url)
    return { kind: AuditTarget.PullRequest, id: `${repository}#${number}` }
  } catch {
    return null
  }
}
const nameOf = ({ params: { owner, name } }: Input) => `${owner}/${name}`

export function intakeRules(sources: Pick<Sources, "repository" | "pullRequests" | "documents">) {
  const onRepository = (action: AuditAction, more: Partial<Rule> = {}): Rule => ({ of: input => ({ action, target: repositoryTarget(nameOf(input)) }), ...more })
  const knownRepository = (input: Input) => sources.repository(nameOf(input))
  const knownDocument = async (name: string) => (await sources.documents(name))[0]
  type Repository = Awaited<ReturnType<typeof knownRepository>>
  return {
    addRepository: {
      of: ({ body: { repository, continuousSync, history } }) => ({ action: AuditAction.RepositoryAdded, target: repositoryTarget(repository), details: { continuousSync, since: history?.since ?? null, until: history?.until ?? null } }),
      before: ({ body: { repository } }) => sources.repository(repository),
      conclude: (_, before: Repository, { body: { continuousSync, history } }) => addedAs(before, continuousSync, history !== undefined),
    },
    setRepository: {
      of(input) {
        const { enabled, continuousSync } = input.body
        const action = enabled !== undefined ? (enabled ? AuditAction.RepositoryEnabled : AuditAction.RepositoryDisabled) : continuousSync ? AuditAction.RepositorySyncEnabled : AuditAction.RepositorySyncDisabled
        return { action, target: repositoryTarget(nameOf(input)) }
      },
      before: async input => (input.body.enabled === false ? holds(sources, nameOf(input)) : knownRepository(input)),
      conclude: (_, before, { body: { enabled, continuousSync } }) => endedAs(enabled === false ? !before : enabled ? before?.enabled : before?.continuousSync === continuousSync),
    },
    archiveRepository: onRepository(AuditAction.RepositoryArchived, { before: knownRepository, conclude: (_, before: Repository) => endedAs(before !== null && before.archivedAt !== null) }),
    restoreRepository: onRepository(AuditAction.RepositoryRestored, { before: knownRepository, conclude: (_, before: Repository) => endedAs(before?.archivedAt === null) }),
    checkRepository: onRepository(AuditAction.RepositoryChecked),
    syncRepository: onRepository(AuditAction.SyncRequested),
    backfillRepository: { of: input => ({ action: AuditAction.BackfillRequested, target: repositoryTarget(nameOf(input)), details: { since: input.body.since, until: input.body.until ?? null } }) },
    retryPullRequest: { of: input => ({ action: AuditAction.PullRequestRetried, target: { kind: AuditTarget.PullRequest, id: `${nameOf(input).toLowerCase()}#${input.params.number}` } }) },
    importPullRequest: {
      of: ({ body: { url } }) => ({ action: AuditAction.PullRequestImported, target: pullRequestTarget(url) }),
      // An address that is none is refused by the import itself, and that is recorded.
      before: async ({ body: { url } }) => pullRequestTarget(url) !== null && isReleased(sources, parsePullRequestUrl(url)),
      conclude: ({ pullRequest: { repository, number } }, isKnown: boolean) => ({ ...endedAs(isKnown), target: { kind: AuditTarget.PullRequest, id: `${repository}#${number}` } }),
    },
    addDocument: {
      of: ({ body: { name, guidance = false } }) => ({ action: AuditAction.DocumentAdded, target: documentTarget(name), details: { guidance } }),
      before: ({ body: { name } }) => knownDocument(name),
      conclude: (_, before?: Document) => endedAs(before !== undefined),
    },
    addDocumentVersion: {
      of: ({ params: { document } }) => ({ action: AuditAction.DocumentVersionAdded, target: documentTarget(document) }),
      before: ({ params: { document } }) => knownDocument(document),
      conclude: ({ versions }, before?: Document) => ({ ...endedAs(versions.length === before?.versions.length), details: { version: versions.length } }),
    },
    setDocument: {
      of: ({ params: { document }, body: { guidance } }) => ({ action: AuditAction.GuidanceChanged, target: documentTarget(document), details: { guidance } }),
      before: ({ params: { document } }) => knownDocument(document),
      conclude: (_, before: Document | undefined, { body: { guidance } }) => endedAs(before?.guidance === guidance),
    },
    retryDocumentVersion: { of: ({ params: { document, version } }) => ({ action: AuditAction.DocumentRetried, target: documentTarget(document), details: { version } }) },
  } satisfies Record<string, Rule>
}

// Null with a simulated identity, whose groups nobody can change.
export function groupRules(groups: Pick<Groups, "list"> | null) {
  const groupTarget = (id: Id) => ({ kind: AuditTarget.Group, id })
  const known = async ({ params: { groupId } }: Input) => (await groups?.list())?.find(({ id }) => id === groupId)
  type Known = Awaited<ReturnType<typeof known>>
  const placing = (action: AuditAction, isInside: boolean): Rule => ({
    of: ({ params: { groupId, memberId } }) => ({ action, target: groupTarget(groupId), details: { memberId } }),
    before: known,
    conclude: (_, before: Known, { params: { memberId } }) => endedAs(before?.memberIds.includes(memberId) === isInside),
  })
  return {
    createGroup: { of: ({ body: { name } }) => ({ action: AuditAction.GroupCreated, target: null, details: { name } }), conclude: ({ id }) => ({ target: groupTarget(id) }) },
    updateGroup: {
      of: ({ params: { groupId } }) => ({ action: AuditAction.GroupUpdated, target: groupTarget(groupId) }),
      before: known,
      conclude: ({ name, description }, before: Known) => ({ ...endedAs(before?.name === name && before?.description === description), details: { name } }),
    },
    deleteGroup: {
      of: ({ params: { groupId } }) => ({ action: AuditAction.GroupDeleted, target: groupTarget(groupId) }),
      before: known,
      // The ID says nothing any more once the group is gone.
      conclude: (_, before: Known) => ({ details: { name: before?.name ?? null } }),
    },
    addGroupMember: placing(AuditAction.GroupMemberAdded, true),
    removeGroupMember: placing(AuditAction.GroupMemberRemoved, false),
  } satisfies Record<string, Rule>
}

export const signInRules = (changes: Pick<SignInChanges, "prepared"> | null) =>
  ({
    prepareSignInSettings: { of: () => ({ action: AuditAction.SignInPrepared, target: null, details: { purpose: "replacement" } }) },
    discardSignInSettings: {
      of: () => ({ action: AuditAction.SignInDiscarded, target: null }),
      before: async () => (await changes?.prepared()) ?? null,
      conclude: (_, before) => endedAs(before === null),
    },
  }) satisfies Record<string, Rule>

export const RUNTIME_RULES = {
  triggerWork: { of: ({ body: { kind } }) => ({ action: AuditAction.WorkTriggered, target: { kind: AuditTarget.Work, id: kind } }), conclude: ({ started }) => ({ details: { started } }) },
} satisfies Record<string, Rule>

// The same for an operator, who calls the sources directly and not over HTTP.
export function operatorSources(audit: Audit, sources: Sources): Sources {
  async function on<T, B>(entry: Described, work: () => Promise<T>, before: () => Promise<B>, conclude: (result: T, before: B) => AuditConclusion): Promise<T> {
    const known = await before()
    return audit.attempt({ ...entry, actor: { kind: "operator" } }, work, result => conclude(result, known))
  }
  const nothing = async () => null
  const repositoryAs = (action: AuditAction, name: string) => ({ action, target: repositoryTarget(name) })
  const documentAt = (name: string) => async () => (await sources.documents(name))[0]
  const retried = (key: DeliveryKey): Described =>
    "repository" in key
      ? { action: AuditAction.PullRequestRetried, target: { kind: AuditTarget.PullRequest, id: `${key.repository.toLowerCase()}#${key.number}` } }
      : { action: AuditAction.DocumentRetried, target: documentTarget(key.document), details: { version: key.version } }
  return {
    ...sources,
    addRepository(name, scope = {}) {
      const { continuousSync = true, history } = scope
      const details = { continuousSync, since: history?.since?.toISOString() ?? null, until: history?.until?.toISOString() ?? null }
      return on({ ...repositoryAs(AuditAction.RepositoryAdded, name), details }, () => sources.addRepository(name, scope), () => sources.repository(name), (_, before) => addedAs(before, continuousSync, history !== undefined))
    },
    setEnabled: (name, enabled) =>
      on(repositoryAs(enabled ? AuditAction.RepositoryEnabled : AuditAction.RepositoryDisabled, name), () => sources.setEnabled(name, enabled), async () => (enabled ? (await sources.repository(name))?.enabled : !(await holds(sources, name))), (_, isSo) => endedAs(isSo)),
    setContinuousSync: (name, continuous) =>
      on(repositoryAs(continuous ? AuditAction.RepositorySyncEnabled : AuditAction.RepositorySyncDisabled, name), () => sources.setContinuousSync(name, continuous), () => sources.repository(name), (_, before) => endedAs(before?.continuousSync === continuous)),
    importPullRequest: (key, options) =>
      on({ action: AuditAction.PullRequestImported, target: { kind: AuditTarget.PullRequest, id: `${key.repository.toLowerCase()}#${key.number}` } }, () => sources.importPullRequest(key, options), () => isReleased(sources, key), (_, isKnown) => endedAs(isKnown)),
    setArchived: (name, archived) =>
      on(repositoryAs(archived ? AuditAction.RepositoryArchived : AuditAction.RepositoryRestored, name), () => sources.setArchived(name, archived), () => sources.repository(name), (_, before) => endedAs(before !== null && (before.archivedAt !== null) === archived)),
    checkAccess: name => on(repositoryAs(AuditAction.RepositoryChecked, name), () => sources.checkAccess(name), nothing, () => ({})),
    sync: name => on(repositoryAs(AuditAction.SyncRequested, name), () => sources.sync(name), nothing, () => ({})),
    backfill: (name, options) => on({ ...repositoryAs(AuditAction.BackfillRequested, name), details: { since: options?.since?.toISOString() ?? null, until: options?.until?.toISOString() ?? null } }, () => sources.backfill(name, options), nothing, () => ({})),
    addDocument: input =>
      on({ action: AuditAction.DocumentAdded, target: documentTarget(input.name), details: { guidance: input.guidance ?? false } }, () => sources.addDocument(input), documentAt(input.name), (_, before) => endedAs(before !== undefined)),
    addVersion: input =>
      on({ action: AuditAction.DocumentVersionAdded, target: documentTarget(input.name) }, () => sources.addVersion(input), documentAt(input.name), ({ version }, before) => ({ ...endedAs(version === before?.versions.length), details: { version } })),
    setGuidance: (name, guidance) =>
      on({ action: AuditAction.GuidanceChanged, target: documentTarget(name), details: { guidance } }, () => sources.setGuidance(name, guidance), documentAt(name), (_, before) => endedAs(before?.guidance === guidance)),
    retry: key => on(retried(key), () => sources.retry(key), nothing, isRetried => endedAs(!isRetried)),
  }
}

// The session of somebody else is personal, for an Admin too. Its member sees it among the own sign-ins.
const PERSONAL = "sessionId"
const viewOf = ({ details, ...event }: AuditEvent): AuditEventView => ({ ...event, details: Object.fromEntries(Object.entries(details).filter(([name]) => name !== PERSONAL)) })

export const createAuditHandlers = (reader: AuditReader): Handlers<typeof AUDIT_OPERATIONS> => ({
  async listAuditEvents({ query: { by, byKind, target, limit, ...query } }) {
    // One more tells whether there is another page.
    const found = await reader.list({ ...query, memberId: by, actorKind: byKind, targetId: target, limit: limit + 1 })
    if (!found) throw new ApiError(ApiErrorCode.InvalidInput, "query: after names no event of this list")
    const items = found.slice(0, limit).map(viewOf)
    return { items, limit, nextAfter: found.length > limit ? items.at(-1)!.id : null }
  },
})
