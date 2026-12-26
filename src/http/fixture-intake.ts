import { ApiError, ApiErrorCode, type Handlers, type INTAKE_OPERATIONS, MemberRole, type Principal, RepositoryAction, type RepositoryView } from "../../contracts/http"
import { INTAKE_FIXTURE } from "../../contracts/http/examples"

type RepositorySwitch = keyof typeof INTAKE_FIXTURE.switched
type Path = { owner: string; name: string }

const conflict = (message: string) => new ApiError(ApiErrorCode.Conflict, message)

function found<T>(record: T | undefined): T {
  if (record === undefined) throw new ApiError(ApiErrorCode.NotFound, "The fixture has no such record")
  return record
}

// One repository, pull request and document for each state that a screen has to show. A repository can be enabled, disabled,
// archived and restored, and a document marked as guidance. Everything else answers as it stands and collects nothing.
// An action that is not offered is refused, and an ordinary member is offered none, as on the real server.
export function createFixtureIntake(): Partial<Handlers<typeof INTAKE_OPERATIONS>> {
  const initial = new Map(INTAKE_FIXTURE.repositories.map(view => [view.repository, view]))
  const repositories = new Map(initial)
  const documents = new Map(INTAKE_FIXTURE.documents.map(document => [document.name, document]))
  // What a member sees of a record, down to the versions of a document.
  function seenBy<T extends object>(principal: Principal, record: T): T {
    if (principal.role === MemberRole.Admin) return record
    const { processing, versions } = record as { processing?: object; versions?: object[] }
    return { ...record, allowedActions: [], ...(processing && { processing: { ...processing, canRetry: false } }), ...(versions && { versions: versions.map(version => seenBy(principal, version)) }) }
  }
  const at = ({ owner, name }: Path) => found(repositories.get(`${owner}/${name}`.toLowerCase()))
  const documentAt = (name: string) => found(documents.get(name))
  const pullsOf = ({ repository }: RepositoryView) => INTAKE_FIXTURE.pullRequests.filter(pullRequest => pullRequest.repository === repository)

  // Gives a repository back the state that it had at first, or that of one that is up to date.
  function turn(view: RepositoryView, to: RepositorySwitch): RepositoryView {
    const first = initial.get(view.repository)!
    const turned = { ...first, ...(to === "collecting" && first.enabled ? {} : INTAKE_FIXTURE.switched[to]) }
    repositories.set(view.repository, turned)
    return turned
  }
  const allowed = (path: Path, action: RepositoryAction): RepositoryView => {
    const view = at(path)
    if (view.allowedActions.includes(action)) return view
    throw conflict(view.archivedAt ? "This repository is archived. Restore it first." : view.enabled ? `Nothing of this repository is read before ${view.pausedUntil}` : "The collection of this repository is disabled")
  }
  const asked = (action: RepositoryAction) => async ({ params }: { params: Path }) => allowed(params, action)

  return {
    listRepositories: async ({ query: { archived = false }, principal }) => ({
      repositories: [...repositories.values()].filter(({ archivedAt }) => (archivedAt !== null) === archived).map(view => seenBy(principal, view)),
    }),
    getRepository: async ({ params, principal }) => seenBy(principal, at(params)),
    async addRepository({ body }) {
      const repository = body.repository.toLowerCase()
      const known = repositories.get(repository)
      if (known?.archivedAt) throw conflict("This repository is archived. Restore it instead of adding it again.")
      if (known) return known
      const empty = INTAKE_FIXTURE.repositories.find(({ status }) => status.reason === "nothing_collected")!
      const added = { ...empty, repository, url: `https://github.com/${repository}` }
      for (const views of [initial, repositories]) views.set(repository, added)
      return added
    },
    async setRepository({ params, body: { enabled } }) {
      if (at(params).enabled === enabled) return at(params)
      return turn(allowed(params, enabled ? RepositoryAction.Enable : RepositoryAction.Disable), enabled ? "collecting" : "disabled")
    },
    archiveRepository: async ({ params }) => turn(at(params), "archived"),
    restoreRepository: async ({ params }) => (at(params).archivedAt ? turn(at(params), "disabled") : at(params)),
    checkRepository: asked(RepositoryAction.CheckAccess),
    syncRepository: asked(RepositoryAction.Sync),
    backfillRepository: asked(RepositoryAction.Backfill),
    async listPullRequests({ params, query: { state, limit, offset }, principal }) {
      const matching = pullsOf(at(params)).filter(({ processing }) => !state || processing.state === state)
      return { items: matching.slice(offset, offset + limit).map(pullRequest => seenBy(principal, pullRequest)), total: matching.length, limit, offset }
    },
    async getPullRequest({ params, principal }) {
      const pullRequest = found(pullsOf(at(params)).find(({ number }) => number === params.number))
      const { admitted } = INTAKE_FIXTURE
      return { pullRequest: seenBy(principal, pullRequest), admitted: pullRequest.beliefCount > 0 ? admitted.pullRequest : admitted.none }
    },
    async retryPullRequest({ params }) {
      const pullRequest = found(pullsOf(at(params)).find(({ number }) => number === params.number))
      if (!at(params).enabled || pullRequest.allowedActions.length === 0) throw conflict("There is nothing to retry")
      return { ...pullRequest, ...INTAKE_FIXTURE.queued }
    },

    listDocuments: async ({ principal }) => ({ documents: [...documents.values()].map(document => seenBy(principal, document)) }),
    getDocument: async ({ params, principal }) => seenBy(principal, documentAt(params.document)),
    async setDocument({ params, body: { guidance } }) {
      const changed = { ...documentAt(params.document), guidance }
      documents.set(changed.name, changed)
      return changed
    },
    async getDocumentVersion({ params, principal }) {
      const answer = found(INTAKE_FIXTURE.versions.find(({ version }) => version.document === params.document && version.version === params.version))
      return { ...answer, version: seenBy(principal, answer.version) }
    },
    async retryDocumentVersion({ params }) {
      const { version } = found(INTAKE_FIXTURE.versions.find(({ version }) => version.document === params.document && version.version === params.version))
      if (version.allowedActions.length === 0) throw conflict("There is nothing to retry")
      return { ...version, ...INTAKE_FIXTURE.queued }
    },
  }
}
