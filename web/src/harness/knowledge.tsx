import { useState } from "react"
import { BeliefKind, beliefKey, type BeliefRef, BeliefState } from "@contracts"
import { useApiQuery, usePagedApiQuery } from "@/api/hooks"
import { Actor, Answer, BeliefLink, BeliefRow, Choice, FindingRow, More, SourceLink, Time, To } from "@/harness/parts"

export function Knowledge() {
  const [state, setState] = useState<BeliefState | undefined>(BeliefState.Active)
  const [kind, setKind] = useState<BeliefKind>()
  const [text, setText] = useState("")
  const list = usePagedApiQuery("listBeliefs", { query: { state, kind, text: text.trim() || undefined, limit: 20 } }, { keepPrevious: true })
  const counts = list.first?.counts
  return (
    <section>
      <h2>Knowledge</h2>
      <label>
        Words <input type="search" value={text} onChange={event => setText(event.target.value)} />
      </label>{" "}
      <Choice label="State" value={state} options={Object.values(BeliefState)} onChange={setState} />{" "}
      <Choice label="Kind" value={kind} options={Object.values(BeliefKind)} onChange={setKind} />
      {counts &&
        Object.entries(counts).map(([name, { observed, asserted, inferred }]) => (
          <p key={name}>
            {name}: {observed} observed, {asserted} asserted, {inferred} inferred
          </p>
        ))}
      <Answer query={{ data: list.items, error: list.error }}>
        {items => (
          <ul aria-label="Beliefs">
            {items.map(belief => (
              <BeliefRow key={beliefKey(belief.ref)} belief={belief} />
            ))}
          </ul>
        )}
      </Answer>
      <More query={list} />
    </section>
  )
}

export function BeliefPage({ at }: { at: BeliefRef }) {
  const query = useApiQuery("getBelief", { params: { beliefKey: at } })
  return (
    <Answer query={query}>
      {({ belief, displayId, isCurrent, head, revisions, replacedBy, replaces, premises, sources, citedBy, findings }) => (
        <article>
          <h2>
            {displayId}@{belief.revision} {belief.claim}
          </h2>
          <p>
            {belief.kind} · {belief.state} · {belief.confidence} confidence · {belief.subject}, {belief.aspect} · applies to {belief.scope}
          </p>
          {!isCurrent && (
            <p>
              This is not the present revision. <BeliefLink to={head}>is.</BeliefLink>
            </p>
          )}
          {belief.retirement_reason && <p>Retired: {belief.retirement_reason}</p>}
          <p>{belief.basis.reason}</p>
          <h3>Sources</h3>
          <ul aria-label="Sources">
            {sources.map(({ ref, source }) => (
              <li key={`${ref.source_id} ${ref.locator}`}>
                <SourceLink to={ref} location={source?.origin.location} />
              </li>
            ))}
          </ul>
          <h3>Rests on</h3>
          <ul aria-label="Premises">
            {premises.map(({ ref, belief }) => (
              <li key={beliefKey(ref)}>
                <BeliefLink to={ref}>{belief?.claim}</BeliefLink> {belief?.state === BeliefState.Retired && "· retired since"}
              </li>
            ))}
          </ul>
          <h3>Cited by</h3>
          <ul>
            {citedBy.map(other => (
              <BeliefRow key={beliefKey(other.ref)} belief={other} />
            ))}
          </ul>
          <h3>Replacement</h3>
          <ul aria-label="Replacement">
            {replacedBy && <BeliefRow belief={replacedBy} />}
            {replaces.map(other => (
              <li key={beliefKey(other.ref)}>
                It replaces <BeliefLink to={other.ref}>{other.claim}</BeliefLink>
              </li>
            ))}
          </ul>
          <h3>Findings</h3>
          <ul>
            {findings.map(finding => (
              <FindingRow key={finding.id} finding={finding} />
            ))}
          </ul>
          <h3>History</h3>
          <ol aria-label="History">
            {revisions.map(({ belief, origin }) => (
              <li key={belief.revision}>
                <BeliefLink to={{ belief_id: belief.id, revision: belief.revision }} /> {belief.state}, <Time at={belief.recorded_at} />
                {origin && (
                  <>
                    {" "}
                    by <Actor actor={origin.actor} />
                  </>
                )}{" "}
                {origin?.ticketId && (
                  <To view="ticket" id={origin.ticketId}>
                    from this finding
                  </To>
                )}
              </li>
            ))}
          </ol>
        </article>
      )}
    </Answer>
  )
}

export function SourcePage({ id, locator }: { id: string; locator?: string }) {
  const detail = useApiQuery("getSource", { params: { sourceId: id } })
  const fragment = useApiQuery("getSourceFragment", { params: { sourceId: id }, query: { locator } })
  return (
    <article>
      <Answer query={detail}>
        {({ source, displayId, citedBy, findings }) => (
          <>
            <h2>
              {displayId} {source.origin.location}
            </h2>
            <p>
              Version {source.origin.version ?? "unknown"} · captured <Time at={source.captured_at} /> · {source.content_hash}
            </p>
            <p>Coverage: {source.coverage}</p>
            <h3>Cited directly by</h3>
            <ul>
              {citedBy.map(({ ref, belief }) => (
                <li key={`${beliefKey(belief.ref)} ${ref.locator}`}>
                  <BeliefLink to={belief.ref}>{belief.claim}</BeliefLink> {ref.locator}
                </li>
              ))}
            </ul>
            <ul>
              {findings.map(finding => (
                <FindingRow key={finding.id} finding={finding} />
              ))}
            </ul>
          </>
        )}
      </Answer>
      <h3>Captured lines</h3>
      <Answer query={fragment}>
        {({ lines, lineCount, isComplete }) => (
          <>
            <pre aria-label="Captured lines">
              {lines.map(({ number, text, isCited }) => (
                <div key={number} data-cited={isCited} className={isCited ? "bg-accent" : undefined}>
                  {String(number).padStart(4)} {text}
                </div>
              ))}
            </pre>
            <p>
              {lines.length} of {lineCount} lines{!isComplete && ", cut off at the limit"}
            </p>
          </>
        )}
      </Answer>
    </article>
  )
}
