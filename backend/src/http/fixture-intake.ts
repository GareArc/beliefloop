import {
  ApiError,
  ApiErrorCode,
  GITHUB_ANSWER_MEANINGS,
  type GITHUB_DIAGNOSTICS_OPERATIONS,
  GITHUB_TEST_MEANINGS,
  type GITHUB_SETTINGS_OPERATIONS,
  type GitHubSettings,
  type Handlers,
  type INGESTION_PROGRESS_OPERATIONS,
  type INTAKE_OPERATIONS,
  type Material,
  type MATERIAL_OPERATIONS,
  MemberRole,
  type Principal,
  type PullRequestView,
  RepositoryAction,
  type RepositoryView,
} from "@beliefloop/contracts/http"
import { EXAMPLES, INTAKE_FIXTURE, MATERIAL_FIXTURE, progressOf, SYNCS, VISIBLE_REPOSITORIES } from "@beliefloop/contracts/http/examples"

type RepositorySwitch = keyof typeof INTAKE_FIXTURE.switched
type Path = { owner: string; name: string }
// The real server checks more of it.
function keyOf(url: string) {
  const [, repository, number] = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(url.trim()) ?? []
  if (!repository) throw new ApiError(ApiErrorCode.InvalidInput, "This is no address of a pull request. It looks like https://github.com/<owner>/<name>/pull/<number>")
  return { repository: repository.toLowerCase(), number: Number(number) }
}
type VersionAnswer = (typeof INTAKE_FIXTURE.versions)[number]

const conflict = (message: string) => new ApiError(ApiErrorCode.Conflict, message)

function found<T>(record: T | undefined): T {
  if (record === undefined) throw new ApiError(ApiErrorCode.NotFound, "The fixture has no such record")
  return record
}

// One repository, pull request and document for each state that a screen has to show. A repository can be enabled, disabled,
// archived and restored, its sync switched, a merged pull request imported by its address, and a document marked as guidance.
// Everything else answers as it stands and collects nothing. GitHub knows no name with `missing` in it, and a pull request
// whose number ends in 9 is not merged.
// An action that is not offered is refused, and an ordinary member is offered none, as on the real server.
//
// The token for GitHub can be replaced and cleared, and only whether there is one is kept. A tested token that contains
// `refused` is refused, and any other one is accepted.
export function createFixtureIntake({ now = Date.now }: { now?: () => number } = {}): Partial<Handlers<typeof INTAKE_OPERATIONS & typeof MATERIAL_OPERATIONS & typeof INGESTION_PROGRESS_OPERATIONS & typeof GITHUB_SETTINGS_OPERATIONS & typeof GITHUB_DIAGNOSTICS_OPERATIONS>> {
  let settings: GitHubSettings = EXAMPLES.getGitHubSettings.response
  function change(expectedVersion: number, memberId: string, token = settings.token): GitHubSettings {
    if (expectedVersion !== settings.version) throw conflict("Somebody changed these settings meanwhile. Read them again")
    return { ...settings, version: expectedVersion + 1, origin: "stored", updatedAt: new Date(now()).toISOString(), updatedBy: memberId, token }
  }

  function answered() {
    const reason = settings.token.isSet ? ("available" as const) : ("credential_missing" as const)
    return { askedAt: new Date(now()).toISOString(), reason, meaning: GITHUB_ANSWER_MEANINGS[reason] }
  }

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
  const pullRequests = [...INTAKE_FIXTURE.pullRequests]
  const pullsOf = ({ repository }: Pick<RepositoryView, "repository">) => pullRequests.filter(pullRequest => pullRequest.repository === repository)

  const actionsOf = (actions: RepositoryAction[], continuousSync: boolean) =>
    actions.filter(action => continuousSync || action !== "sync").map(action => (action === "disable_sync" || action === "enable_sync" ? (continuousSync ? "disable_sync" : "enable_sync") : action))
  // Gives a repository back the state that it had at first, or that of one that is up to date.
  function turn(view: RepositoryView, to: RepositorySwitch): RepositoryView {
    const first = initial.get(view.repository)!
    const turned = { ...first, ...(to === "collecting" && first.enabled ? {} : INTAKE_FIXTURE.switched[to]) }
    turned.allowedActions = actionsOf(turned.allowedActions, turned.continuousSync)
    repositories.set(view.repository, turned)
    return turned
  }
  const allowed = (path: Path, action: RepositoryAction): RepositoryView => {
    const view = at(path)
    if (view.allowedActions.includes(action)) return view
    throw conflict(view.archivedAt ? "This repository is archived. Restore it first." : view.enabled ? `Nothing of this repository is read before ${view.pausedUntil}` : "The collection of this repository is disabled")
  }
  const save = (view: RepositoryView) => {
    repositories.set(view.repository, view)
    return view
  }
  const nothingFound = { pending: 0, admitted: 0, empty: 0, failed: 0 }
  // One that nobody collected anything of, with the actions that go with its sync.
  function begin(repository: string, continuousSync: boolean): RepositoryView {
    const like = INTAKE_FIXTURE.repositories.find(({ status }) => status.reason === (continuousSync ? "nothing_collected" : "sync_off"))!
    const added = { ...like, repository, url: `https://github.com/${repository}`, pullRequests: nothingFound }
    initial.set(repository, added)
    return save(added)
  }
  function withSync(view: RepositoryView, continuousSync: boolean): RepositoryView {
    if (view.continuousSync === continuousSync) return view
    const { status, allowedActions, nextSyncAt } = begin(view.repository, continuousSync)
    return save({ ...view, continuousSync, ...(view.enabled ? { status, allowedActions, nextSyncAt } : { allowedActions: actionsOf(view.allowedActions, continuousSync) }) })
  }
  const backfilled = (view: RepositoryView, { since, until = null }: { since: string; until?: string | null }) =>
    save({ ...view, status: { state: "waiting", reason: "sync_due", until: null }, backfill: { since, until, startedAt: new Date(now()).toISOString(), reachedBackTo: null, finishedAt: null, state: "waiting", pullRequests: nothingFound } })

  // What GitHub would say about it.
  function pullRequestMaterial(url: string): Material {
    const key = keyOf(url)
    if (key.repository.includes("missing")) throw new ApiError(ApiErrorCode.NotFound, `GitHub does not know pull request ${key.number} of this repository, or the token may not see it`)
    const record = pullsOf(key).find(({ number }) => number === key.number) ?? null
    const isMerged = record !== null || key.number % 10 !== 9
    const { read } = MATERIAL_FIXTURE
    const { headRevision, mergedAt } = read.pullRequest!
    const canonical = `https://github.com/${key.repository}/pull/${key.number}`
    return {
      ...read,
      reference: `pull-request/${key.repository}/${key.number}@${headRevision}`,
      title: record?.title ?? read.title,
      origin: { location: `${key.repository}/pull/${key.number}`, url: canonical, version: headRevision },
      limitations: isMerged ? [] : ["It is not merged, so its content can still change."],
      readAt: new Date(now()).toISOString(),
      pullRequest: { ...read.pullRequest!, ...key, state: isMerged ? "merged" : "open", mergedAt: isMerged ? mergedAt : null, importRefusal: isMerged ? null : "This pull request is not merged. Only what was merged into main can be taken in", record },
    }
  }
  const asked = (action: RepositoryAction) => async ({ params }: { params: Path }) => allowed(params, action)

  return {
    getGitHubSettings: async () => settings,
    async updateGitHubSettings({ body: { expectedVersion, validateOnly, token }, viewerId }) {
      const changed = change(expectedVersion, viewerId, { isSet: token.action === "replace", isReadable: true })
      if (!validateOnly) settings = changed
      return changed
    },
    resetGitHubSettings: async ({ body, viewerId }) => (settings = change(body.expectedVersion, viewerId)),
    async testGitHubSettings({ body: { token } }) {
      const outcome = token === undefined && !settings.token.isSet ? "not_set" : token?.includes("refused") ? "refused" : "accepted"
      const { rateLimit } = EXAMPLES.testGitHubSettings.response
      return { outcome, testedAt: new Date(now()).toISOString(), meaning: GITHUB_TEST_MEANINGS[outcome], rateLimit: outcome === "accepted" ? rateLimit : null }
    },
    // Nobody is asked. Without a token the answer says so, as on the real server.
    getGitHubConnection: async () => ({ ...EXAMPLES.getGitHubConnection.response, ...answered(), credential: settings.token, ...(!settings.token.isSet && { account: null, reach: null }) }),
    async discoverRepositories({ query: { page, limit } }) {
      const known = settings.token.isSet ? VISIBLE_REPOSITORIES : []
      const items = known.slice((page - 1) * limit, page * limit).map(visible => {
        const added = repositories.get(visible.repository)
        return { ...visible, subscription: added ? { enabled: added.enabled, continuousSync: added.continuousSync, archivedAt: added.archivedAt } : null }
      })
      return { ...EXAMPLES.discoverRepositories.response, ...answered(), ...(!settings.token.isSet && { reach: null }), items, page, limit, hasNext: page * limit < known.length }
    },
    async inspectRepository({ params }) {
      const repository = `${params.owner}/${params.name}`.toLowerCase()
      const { response } = EXAMPLES.inspectRepository
      const added = repositories.get(repository)
      if (added?.archivedAt) throw conflict("This repository is archived. Restore it first.")
      const subscription = added ? { enabled: added.enabled, continuousSync: added.continuousSync, archivedAt: added.archivedAt } : null
      if (repository.includes("missing")) return { ...response, askedAt: new Date(now()).toISOString(), reason: "not_found", meaning: GITHUB_ANSWER_MEANINGS.not_found, repository, subscription, remote: null, collectsDefaultBranch: null }
      const visible = VISIBLE_REPOSITORIES.find(each => each.repository === repository)
      const remote = visible ? { defaultBranch: visible.defaultBranch, visibility: visible.visibility, isArchivedOnGitHub: visible.isArchivedOnGitHub } : response.remote!
      return { ...response, askedAt: new Date(now()).toISOString(), repository, subscription, remote, collectsDefaultBranch: remote.defaultBranch === response.collectedBranch }
    },
    // Only one repository of the fixture has a history.
    async listRepositorySyncs({ params, query: { limit, offset } }) {
      const own = at(params).repository === "acme/gateway" ? SYNCS : []
      return { items: own.slice(offset, offset + limit), total: own.length, limit, offset }
    },
    async getIntakeCapabilities() {
      const { github, documents, integrations } = EXAMPLES.getIntakeCapabilities.response
      const { token: credential } = settings
      return {
        github: { ...github, hasToken: credential.isSet },
        documents,
        // A repository of the fixture is refused.
        integrations: integrations.map(integration => (integration.id === "github" ? { ...integration, credential, state: "degraded" as const, reason: "access_refused" as const, note: "GitHub refuses at least one repository. Test the token and check its permissions." } : integration)),
      }
    },

    listRepositories: async ({ query: { archived = false }, principal }) => ({
      repositories: [...repositories.values()].filter(({ archivedAt }) => (archivedAt !== null) === archived).map(view => seenBy(principal, view)),
    }),
    getRepository: async ({ params, principal }) => seenBy(principal, at(params)),
    async addRepository({ body }) {
      const repository = body.repository.toLowerCase()
      const known = repositories.get(repository)
      if (known?.archivedAt) throw conflict("This repository is archived. Restore it instead of adding it again.")
      if (!body.continuousSync && !body.history) throw new ApiError(ApiErrorCode.InvalidInput, "Choose a period, or what is merged from now on. Otherwise nothing would be collected")
      const view = known ? (body.continuousSync ? withSync(known, true) : known) : begin(repository, body.continuousSync)
      return body.history ? backfilled(view, body.history) : view
    },
    async setRepository({ params, body }) {
      if ("continuousSync" in body) {
        const { continuousSync } = body
        const known = at(params)
        return known.continuousSync === continuousSync ? known : withSync(allowed(params, continuousSync ? RepositoryAction.EnableSync : RepositoryAction.DisableSync), continuousSync)
      }
      const { enabled } = body
      if (at(params).enabled === enabled) return at(params)
      return turn(allowed(params, enabled ? RepositoryAction.Enable : RepositoryAction.Disable), enabled ? "collecting" : "disabled")
    },
    archiveRepository: async ({ params }) => turn(at(params), "archived"),
    restoreRepository: async ({ params }) => (at(params).archivedAt ? turn(at(params), "disabled") : at(params)),
    checkRepository: asked(RepositoryAction.CheckAccess),
    syncRepository: asked(RepositoryAction.Sync),
    backfillRepository: async ({ params, body }) => backfilled(allowed(params, RepositoryAction.Backfill), body),
    async importPullRequest({ body: { url } }) {
      const { pullRequest: read } = pullRequestMaterial(url)
      const { repository, number, headRevision, mergedAt, importRefusal, record } = read!
      if (repositories.get(repository)?.archivedAt) throw conflict(`The repository ${repository} is archived. Restore it first.`)
      if (record) {
        // Asked for alone, it no longer waits for its repository.
        const pullRequest = record.status.reason === "disabled" ? { ...record, ...INTAKE_FIXTURE.queued } : record
        pullRequests[pullRequests.indexOf(record)] = pullRequest
        return { pullRequest, isNew: false }
      }
      if (importRefusal) throw conflict(importRefusal)
      const view = repositories.get(repository) ?? begin(repository, false)
      const stamp = new Date(now()).toISOString()
      const pullRequest: PullRequestView = { ...INTAKE_FIXTURE.pullRequests.find(({ requestedAt }) => requestedAt !== null)!, ...INTAKE_FIXTURE.queued, repository, number, url: `https://github.com/${repository}/pull/${number}`, headRevision, mergedAt: mergedAt!, foundAt: stamp, requestedAt: stamp }
      pullRequests.unshift(pullRequest)
      save({ ...view, status: view.enabled ? { state: "waiting", reason: "processing_queued", until: null } : view.status, pullRequests: { ...view.pullRequests, pending: view.pullRequests.pending + 1 } })
      return { pullRequest, isNew: true }
    },
    async readMaterial({ body, principal }) {
      const refuseNew = (what: string) => {
        if (principal.role !== MemberRole.Admin) throw new ApiError(ApiErrorCode.Forbidden, `Only an Admin may read ${what}`)
      }
      if (body.type === "pull_request") {
        const known = pullRequests.find(({ url }) => url === body.url)
        if (known?.status.reason !== "admitted") refuseNew("a pull request that was not taken in")
        return pullRequestMaterial(body.url)
      }
      if (body.type === "upload") refuseNew("an upload")
      const { upload } = MATERIAL_FIXTURE
      const readAt = new Date(now()).toISOString()
      if (body.type === "upload") return { ...upload, title: body.name, origin: { ...upload.origin, location: body.name }, readAt }
      if (body.type === "source") throw new ApiError(ApiErrorCode.NotFound, "The fixture has no such record")
      const own = INTAKE_FIXTURE.versions.filter(({ version }) => version.document === body.document)
      const { version, text, admitted } = found(own.find(({ version }) => version.version === (body.version ?? Math.max(...own.map(({ version }) => version.version)))))
      const { document, contentHash, lines, bytes, coverage } = version
      return { ...upload, type: "document", reference: `document/${encodeURIComponent(document)}/${version.version}`, title: document, origin: { location: document, url: null, version: String(version.version) }, isTakenIn: admitted.sources.length > 0, sourceId: admitted.sources[0]?.source_id ?? null, text, contentHash, lines, bytes, shownLines: lines, coverage, readAt }
    },
    getIngestionProgress: async () => progressOf(new Date(now()).toISOString(), { repositories: [...repositories.values()], pullRequests, versions: INTAKE_FIXTURE.versions }),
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
    // The real server finds the smallest difference. This one replaces the whole text, which is correct and shows the form.
    async compareDocumentVersions({ params, query }) {
      const [from, to] = [query.from, query.to].map(number => found(INTAKE_FIXTURE.versions.find(({ version }) => version.document === params.document && version.version === number))) as [VersionAnswer, VersionAnswer]
      const compared = ({ version: { version, format, contentHash, lines, bytes, addedAt }, text }: VersionAnswer) => ({ version, format, contentHash, lines, bytes, addedAt, endsWithLineFeed: text.endsWith("\n") })
      const linesOf = ({ text }: VersionAnswer) => text.replace(/\n$/, "").split("\n")
      const isIdentical = from.text === to.text
      const removed = isIdentical ? [] : linesOf(from).map((text, index) => ({ change: "removed" as const, from: index + 1, to: null, text }))
      const added = isIdentical ? [] : linesOf(to).map((text, index) => ({ change: "added" as const, from: null, to: index + 1, text }))
      return { document: params.document, from: compared(from), to: compared(to), isIdentical, added: added.length, removed: removed.length, hunks: isIdentical ? [] : [{ lines: [...removed, ...added] }], isMinimal: isIdentical, isComplete: true }
    },
    async retryDocumentVersion({ params }) {
      const { version } = found(INTAKE_FIXTURE.versions.find(({ version }) => version.document === params.document && version.version === params.version))
      if (version.allowedActions.length === 0) throw conflict("There is nothing to retry")
      return { ...version, ...INTAKE_FIXTURE.queued }
    },
  }
}
