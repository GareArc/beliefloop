import { type ChangeEvent, useState } from "react"
import { beliefKey } from "@beliefloop/contracts"
import { type AdmittedView, type IntakeProcessing, IntakeState, type RepositoryView } from "@beliefloop/contracts/http"
import type { ApiInput } from "@/api/client"
import { base64Of } from "@/api/document-file"
import { useApiMutation, useApiQuery, usePagedApiQuery } from "@/api/hooks"
import { Answer, BeliefLink, Choice, Failure, More, SourceLink, Time, To } from "@/harness/parts"

const DAY = 24 * 60 * 60 * 1000

const pathOf = (repository: string) => {
  const [owner = "", name = ""] = repository.split("/")
  return { owner, name }
}

function Processing({ processing: { state, attempts, failure }, beliefCount }: { processing: IntakeProcessing; beliefCount: number }) {
  return (
    <>
      {state} after {attempts} attempts, {beliefCount} Beliefs {failure && <span role="alert">{failure.message}</span>}
    </>
  )
}

function Admitted({ admitted: { sources, beliefs, linkedFindings } }: { admitted: AdmittedView }) {
  return (
    <>
      <h3>What it brought in</h3>
      {sources.map(source => (
        <SourceLink key={source.source_id} to={source} location="Capture" />
      ))}
      <ul aria-label="Admitted Beliefs">
        {beliefs.map(({ ref, claim, kind, locators, isActive }) => (
          <li key={beliefKey(ref)}>
            <BeliefLink to={ref}>{claim}</BeliefLink> · {kind} · {locators.join(", ")} {!isActive && "· retired since"}
          </li>
        ))}
      </ul>
      {/* The link says that a finding cites these Beliefs. It does not say that there is a conflict now. */}
      <h3>Linked findings</h3>
      <ul>
        {linkedFindings.map(({ ticketId, displayId, question, isResolved }) => (
          <li key={ticketId}>
            <To view="ticket" id={ticketId}>
              {displayId} {question}
            </To>{" "}
            · {isResolved ? "resolved" : "open"}
          </li>
        ))}
      </ul>
    </>
  )
}

export function Repositories() {
  const list = useApiQuery("listRepositories")
  const capabilities = useApiQuery("getIntakeCapabilities")
  const add = useApiMutation("addRepository")
  const [repository, setRepository] = useState("")
  return (
    <section>
      <h2>Repositories</h2>
      <Answer query={capabilities}>
        {({ github }) => (
          <p>
            Merged pull requests of {github.branch}, every {github.syncEverySeconds} seconds. {github.hasToken ? "Private repositories can be read." : "Only public repositories can be read."}
          </p>
        )}
      </Answer>
      <label>
        Repository <input value={repository} placeholder="owner/name" onChange={event => setRepository(event.target.value)} />
      </label>{" "}
      <button type="button" disabled={add.isPending || !repository.includes("/")} onClick={() => add.mutate({ body: { repository: repository.trim() } })}>
        Add
      </button>
      <Failure error={add.error} />
      <Answer query={list}>
        {({ repositories }) => repositories.map(view => <Repository key={view.repository} view={view} />)}
      </Answer>
    </section>
  )
}

function Repository({ view }: { view: RepositoryView }) {
  const params = pathOf(view.repository)
  const [state, setState] = useState<IntakeState>()
  const [since, setSince] = useState(() => new Date(Date.now() - 7 * DAY).toISOString().slice(0, 10))
  const history = usePagedApiQuery("listPullRequests", { params, query: { state, limit: 20 } }, { keepPrevious: true })
  const set = useApiMutation("setRepository")
  const check = useApiMutation("checkRepository")
  const sync = useApiMutation("syncRepository")
  const backfill = useApiMutation("backfillRepository")
  const retry = useApiMutation("retryPullRequest")
  const { pending, admitted, empty, failed } = view.pullRequests
  return (
    <section aria-label={view.repository}>
      <h3>{view.repository}</h3>
      <p>
        {view.enabled ? "enabled" : "disabled"} · access {view.access.status} · {view.isSyncing ? "syncing now" : "idle"} · last sync {view.lastSyncedAt ? <Time at={view.lastSyncedAt} /> : "never"} ·{" "}
        {pending} pending, {admitted} admitted, {empty} empty, {failed} failed
      </p>
      {view.pausedUntil && (
        <p>
          Paused until <Time at={view.pausedUntil} />
        </p>
      )}
      {view.failure && <p role="alert">{view.failure.message}</p>}
      {view.backfill && (
        <p>
          Backfill {view.backfill.finishedAt ? "finished" : "reads"}, reached back to {view.backfill.reachedBackTo ? <Time at={view.backfill.reachedBackTo} /> : "nothing yet"}
        </p>
      )}
      <button type="button" disabled={set.isPending} onClick={() => set.mutate({ params, body: { enabled: !view.enabled } })}>
        {view.enabled ? "Disable" : "Enable"}
      </button>{" "}
      <button type="button" disabled={check.isPending} onClick={() => check.mutate({ params })}>
        Check access
      </button>{" "}
      <button type="button" disabled={!view.enabled || view.isSyncing || sync.isPending} onClick={() => sync.mutate({ params })}>
        Sync now
      </button>{" "}
      <label>
        Since <input type="date" value={since} onChange={event => setSince(event.target.value)} />
      </label>{" "}
      <button type="button" disabled={!view.enabled || since === "" || backfill.isPending} onClick={() => backfill.mutate({ params, body: { since: new Date(since).toISOString() } })}>
        Backfill
      </button>
      <Failure error={set.error ?? check.error ?? sync.error ?? backfill.error ?? retry.error} />
      <Choice label="State" value={state} options={Object.values(IntakeState)} onChange={setState} />
      <Answer query={{ data: history.items, error: history.error }}>
        {items => (
          <ul aria-label="Pull requests">
            {items.map(({ number, title, mergedAt, processing, beliefCount }) => (
              <li key={number}>
                <To view="pull" id={view.repository} number={number}>
                  #{number} {title}
                </To>{" "}
                · merged <Time at={mergedAt} /> · <Processing processing={processing} beliefCount={beliefCount} />{" "}
                {processing.canRetry && (
                  <button type="button" disabled={retry.isPending} onClick={() => retry.mutate({ params: { ...params, number } })}>
                    Try again
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Answer>
      <More query={history} />
    </section>
  )
}

export function Pull({ repository, number }: { repository: string; number: number }) {
  const query = useApiQuery("getPullRequest", { params: { ...pathOf(repository), number } })
  return (
    <Answer query={query}>
      {({ pullRequest: { title, url, headRevision, mergedAt, processing, beliefCount }, admitted }) => (
        <article>
          <h2>
            {repository}#{number} {title}
          </h2>
          <p>
            <a href={url}>{url}</a> at {headRevision} · merged <Time at={mergedAt} />, which says nothing about a deployment · <Processing processing={processing} beliefCount={beliefCount} />
          </p>
          <Admitted admitted={admitted} />
        </article>
      )}
    </Answer>
  )
}

type Content = ApiInput<"previewDocument">["body"]

export function Documents() {
  const list = useApiQuery("listDocuments")
  const { data: { documents } = {} } = useApiQuery("getIntakeCapabilities")
  const preview = useApiMutation("previewDocument")
  const add = useApiMutation("addDocument")
  const addVersion = useApiMutation("addDocumentVersion")
  const set = useApiMutation("setDocument")
  const [name, setName] = useState("")
  const [content, setContent] = useState<Content["content"]>({ text: "" })
  const [guidance, setGuidance] = useState(false)
  const [refusal, setRefusal] = useState<string>()

  const choose = async ({ target: { files } }: ChangeEvent<HTMLInputElement>) => {
    const file = files?.[0]
    if (!file) return
    const isTooLarge = documents !== undefined && file.size > documents.maxBytes
    setRefusal(isTooLarge ? `The file is larger than ${documents.maxBytes} bytes` : undefined)
    if (isTooLarge) return
    setName(file.name)
    setContent({ base64: await base64Of(file) })
  }
  const isKnown = list.data?.documents.some(document => document.name === name) ?? false
  const isBlocked = name.trim() === "" || ("text" in content && content.text.trim() === "") || add.isPending || addVersion.isPending
  const save = () => (isKnown ? addVersion.mutate({ params: { document: name }, body: { content } }) : add.mutate({ body: { name, guidance, content } }))
  return (
    <section>
      <h2>Documents</h2>
      {documents && (
        <p>
          {documents.formats.flatMap(({ extensions }) => extensions).join(", ")} in {documents.encoding}, up to {documents.maxBytes} bytes
        </p>
      )}
      <form aria-label="Document" onSubmit={event => event.preventDefault()}>
        <label>
          Name <input value={name} onChange={event => setName(event.target.value)} />
        </label>{" "}
        <label>
          File <input type="file" accept={documents?.formats.flatMap(({ extensions }) => extensions).join()} onChange={choose} />
        </label>
        <label>
          Text <textarea value={"text" in content ? content.text : ""} onChange={event => setContent({ text: event.target.value })} className="block w-full border" />
        </label>
        <label>
          <input type="checkbox" checked={guidance} disabled={isKnown} onChange={event => setGuidance(event.target.checked)} /> team guidance
        </label>{" "}
        <button type="button" disabled={isBlocked || preview.isPending} onClick={() => preview.mutate({ body: { name, content } })}>
          Preview
        </button>{" "}
        <button type="button" disabled={isBlocked} onClick={save}>
          {isKnown ? "Add version" : "Add document"}
        </button>
        {refusal && <p role="alert">{refusal}</p>}
        <Failure error={preview.error ?? add.error ?? addVersion.error ?? set.error} />
      </form>
      {preview.data && (
        <section aria-label="Preview">
          <p>
            {preview.data.format}, {preview.data.lines} lines, {preview.data.bytes} bytes. {preview.data.coverage} {preview.data.omissions.join(" ")}
          </p>
          <pre>{preview.data.text}</pre>
        </section>
      )}
      <Answer query={list}>
        {({ documents }) => (
          <ul aria-label="Documents">
            {documents.map(({ name, guidance, versions }) => (
              <li key={name}>
                {name} {guidance && "· team guidance"}{" "}
                <button type="button" disabled={set.isPending} onClick={() => set.mutate({ params: { document: name }, body: { guidance: !guidance } })}>
                  {guidance ? "No guidance" : "Set as guidance"}
                </button>
                <ul>
                  {versions.map(({ version, addedAt, processing, beliefCount, maintenance }) => (
                    <li key={version}>
                      <To view="document" id={name} number={version}>
                        version {version}
                      </To>{" "}
                      · <Time at={addedAt} /> · <Processing processing={processing} beliefCount={beliefCount} /> {maintenance && `· check of older Beliefs ${maintenance}`}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Answer>
    </section>
  )
}

export function DocumentVersion({ document, version }: { document: string; version: number }) {
  const params = { document, version }
  const query = useApiQuery("getDocumentVersion", { params })
  const retry = useApiMutation("retryDocumentVersion")
  return (
    <Answer query={query}>
      {({ version: { processing, beliefCount, coverage, contentHash }, text, admitted }) => (
        <article>
          <h2>
            {document}, version {version}
          </h2>
          <p>
            {contentHash} · {coverage} · <Processing processing={processing} beliefCount={beliefCount} />
          </p>
          {processing.canRetry && (
            <button type="button" disabled={retry.isPending} onClick={() => retry.mutate({ params })}>
              Try again
            </button>
          )}
          <Failure error={retry.error} />
          <pre aria-label="Text">{text}</pre>
          <Admitted admitted={admitted} />
        </article>
      )}
    </Answer>
  )
}
