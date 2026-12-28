import { useState } from "react"
import { beliefKey, type BeliefRef, type SourceRef } from "@beliefloop/contracts"
import { ActivityType, type JudgmentDetail, SearchKind } from "@beliefloop/contracts/http"
import { useApiMutation, useApiQuery, usePagedApiQuery } from "@/api/hooks"
import { Actor, Answer, BeliefLink, BeliefRow, Choice, Failure, FindingRow, More, SourceLink, Time, To, Usage } from "@/harness/parts"

const OUTCOMES = ["finding", "aligned", "none"] as const

export function Analyses() {
  const [outcome, setOutcome] = useState<(typeof OUTCOMES)[number]>()
  const list = usePagedApiQuery("listJudgments", { query: { outcome, limit: 20 } }, { keepPrevious: true })
  return (
    <section>
      <h2>Analyses</h2>
      <Choice label="Outcome" value={outcome} options={OUTCOMES} onChange={setOutcome} />
      <Answer query={{ data: list.items, error: list.error }}>
        {items => (
          <ul aria-label="Analyses">
            {items.map(({ operationId, displayId, headline, aligned, unresolved, inferences, ticketIds, recordedAt }) => (
              <li key={operationId}>
                <To view="analysis" id={operationId}>
                  {displayId} {headline}
                </To>{" "}
                · {aligned} aligned, {unresolved} unresolved, {inferences} inferred, {ticketIds.length} findings · <Time at={recordedAt} />
              </li>
            ))}
          </ul>
        )}
      </Answer>
      <More query={list} />
    </section>
  )
}

export function Analysis({ id }: { id: string }) {
  const query = useApiQuery("getJudgment", { params: { operationId: id } })
  return <Answer query={query}>{judgment => <Judgment judgment={judgment} />}</Answer>
}

function Judgment({ judgment: { summary, results, runs, recordedBy, beliefs, sources } }: { judgment: JudgmentDetail }) {
  // The answer names every record once, so no reference needs a request of its own.
  const claimOf = (ref: BeliefRef) => beliefs.find(cited => beliefKey(cited.ref) === beliefKey(ref))?.belief?.claim ?? "This record cannot be found."
  const locationOf = (ref: SourceRef) => sources.find(cited => cited.ref.source_id === ref.source_id)?.source?.origin.location
  const Evidence = ({ premises, sources }: { premises: BeliefRef[]; sources: SourceRef[] }) => (
    <ul>
      {premises.map(ref => (
        <li key={beliefKey(ref)}>
          <BeliefLink to={ref}>{claimOf(ref)}</BeliefLink>
        </li>
      ))}
      {sources.map(ref => (
        <li key={`${ref.source_id} ${ref.locator}`}>
          <SourceLink to={ref} location={locationOf(ref)} />
        </li>
      ))}
    </ul>
  )
  return (
    <article>
      <h2>
        {summary.displayId} {summary.headline}
      </h2>
      <p>
        <Actor actor={summary.actor} />, <Time at={summary.recordedAt} />
      </p>
      <h3>Results</h3>
      {results.map(({ seed, belief, status, assessment, reason, premises, sources, outputs }) => (
        <section key={beliefKey(seed)} aria-label="Seed">
          <p>
            Looked at <BeliefLink to={seed}>{belief?.claim}</BeliefLink> · {status} · {assessment ?? "no statement on alignment"}
          </p>
          {reason && <p>{reason}</p>}
          <Evidence premises={premises} sources={sources} />
          {outputs.length === 0 && <p>It led to no output that can be shown.</p>}
          {outputs.map(output =>
            output.type === "review" ? (
              <div key={output.ticketId}>
                Asked{" "}
                <To view="ticket" id={output.ticketId}>
                  {output.question}
                </To>{" "}
                {output.reason}
                <Evidence premises={output.premises} sources={output.sources} />
              </div>
            ) : (
              <div key={output.belief ? beliefKey(output.belief.ref) : output.claim}>
                Inferred {output.belief ? <BeliefLink to={output.belief.ref}>{output.claim}</BeliefLink> : output.claim}
                <Evidence premises={output.premises} sources={output.sources} />
              </div>
            ),
          )}
        </section>
      ))}
      <h3>Runs</h3>
      {runs.map(({ runId, status, failure, projections, searches, evidence, usage }) => (
        <section key={runId} aria-label="Run">
          <h4>
            {runId} · {status ?? "its end was not recorded"} {runId === recordedBy && "· recorded the decision"}
          </h4>
          {failure && <p role="alert">{failure.message}</p>}
          <p>{projections.map(({ projection, checkpoint, status }) => `${projection}: ${status} at ${checkpoint}`).join(", ")}</p>
          <ul aria-label="Searches">
            {searches.map(({ operation, query, hits, contributions }, index) => (
              <li key={index}>
                {operation} “{query}”: {hits.length} hits · {contributions.map(({ projection, status, limitations }) => [projection, status, ...limitations].join(" ")).join("; ")}
              </li>
            ))}
          </ul>
          {/* A stage says how far a record came. Nothing records why one was passed over, so nothing says so here. */}
          <ul aria-label="Records">
            {evidence.map(({ record, stage, seeds }) => (
              <li key={`${stage} ${JSON.stringify(record)}`}>
                {stage}: {"belief" in record ? <BeliefLink to={record.belief}>{claimOf(record.belief)}</BeliefLink> : <SourceLink to={record.source} location={locationOf(record.source)} />}{" "}
                {seeds === "unknown" && "· used for an unknown Seed"}
              </li>
            ))}
          </ul>
          <Usage usage={usage} />
        </section>
      ))}
    </article>
  )
}

export function Activity() {
  const [type, setType] = useState<ActivityType>()
  const list = usePagedApiQuery("listActivity", { query: { type, limit: 20 } }, { keepPrevious: true })
  return (
    <section>
      <h2>Activity</h2>
      <Choice label="Type" value={type} options={Object.values(ActivityType)} onChange={setType} />
      <p>
        {Object.entries(list.first?.counts ?? {})
          .map(([name, count]) => `${count} ${name}`)
          .join(", ")}
      </p>
      <Answer query={{ data: list.items, error: list.error }}>
        {items => (
          <ul aria-label="Activity">
            {items.map(({ id, type, at, actor, headline, outcome, judgmentId, ticketIds, beliefs, intake }) => (
              <li key={id}>
                <Time at={at} /> · {type}: {outcome} · <Actor actor={actor} /> · {headline}{" "}
                {judgmentId && (
                  <To view="analysis" id={judgmentId}>
                    analysis
                  </To>
                )}{" "}
                {ticketIds.map(ticketId => (
                  <To key={ticketId} view="ticket" id={ticketId}>
                    finding
                  </To>
                ))}{" "}
                {beliefs.map(ref => (
                  <BeliefLink key={beliefKey(ref)} to={ref} />
                ))}{" "}
                {intake && "repository" in intake && (
                  <To view="pull" id={intake.repository} number={intake.number}>
                    pull request
                  </To>
                )}
                {intake && "document" in intake && (
                  <To view="document" id={intake.document} number={intake.version}>
                    document
                  </To>
                )}
              </li>
            ))}
          </ul>
        )}
      </Answer>
      <More query={list} />
    </section>
  )
}

export function Search() {
  const [text, setText] = useState("")
  const [kind, setKind] = useState<SearchKind>()
  const q = text.trim()
  const query = useApiQuery("search", { query: { q, kind } }, { enabled: q !== "", keepPrevious: true })
  return (
    <section>
      <h2>Search</h2>
      <label>
        Words <input type="search" value={text} onChange={event => setText(event.target.value)} />
      </label>{" "}
      <Choice label="Kind" value={kind} options={Object.values(SearchKind)} onChange={setKind} />
      {q !== "" && (
        <Answer query={query}>
          {({ findings, beliefs, judgments, topics }) => (
            <>
              <h3>{findings.total} findings</h3>
              <ul aria-label="Found findings">
                {findings.items.map(finding => (
                  <FindingRow key={finding.id} finding={finding} />
                ))}
              </ul>
              <h3>{beliefs.total} Beliefs</h3>
              <ul>
                {beliefs.items.map(belief => (
                  <BeliefRow key={beliefKey(belief.ref)} belief={belief} />
                ))}
              </ul>
              <h3>{judgments.total} analyses</h3>
              <ul>
                {judgments.items.map(({ operationId, displayId, headline }) => (
                  <li key={operationId}>
                    <To view="analysis" id={operationId}>
                      {displayId} {headline}
                    </To>
                  </li>
                ))}
              </ul>
              <h3>{topics.total} Topics</h3>
              <ul>
                {topics.items.map(({ id, name }) => (
                  <li key={id}>
                    <To view="findings" id={id}>
                      {name}
                    </To>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Answer>
      )}
    </section>
  )
}

export function Topics() {
  const [text, setText] = useState("")
  const list = usePagedApiQuery("listTopics", { query: { text: text.trim() || undefined, limit: 20 } }, { keepPrevious: true })
  const pin = useApiMutation("pinTopic")
  return (
    <section>
      <h2>Topics</h2>
      <label>
        Words <input type="search" value={text} onChange={event => setText(event.target.value)} />
      </label>
      <Failure error={pin.error} />
      <Answer query={{ data: list.items, error: list.error }}>
        {items => (
          <ul aria-label="Topics">
            {items.map(({ id, name, description, findings, beliefs, unreadPriority, isPinned }) => (
              <li key={id}>
                <To view="findings" id={id}>
                  {name}
                </To>{" "}
                {description} · {findings} findings · {beliefs.active} active and {beliefs.retired} retired Beliefs · {unreadPriority} unread priority{" "}
                <button type="button" disabled={pin.isPending} onClick={() => pin.mutate({ params: { topicId: id }, body: { pinned: !isPinned } })}>
                  {isPinned ? "Unpin" : "Pin"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Answer>
      <More query={list} />
    </section>
  )
}
