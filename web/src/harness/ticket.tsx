import { type FormEvent, useState } from "react"
import { beliefKey } from "@beliefloop/contracts"
import type { TicketDetail } from "@beliefloop/contracts/http"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { Actor, Answer, BeliefLink, Failure, SourceLink, Time, To, Usage } from "@/harness/parts"

export function Ticket({ id }: { id: string }) {
  const ticket = useApiQuery("getTicket", { params: { ticketId: id } })
  const mark = useApiMutation("markFindings")
  return (
    <Answer query={ticket}>
      {({ finding, reason, judgment, cited, discussion, resolution, canComment }) => (
        <article>
          <h2>
            {finding.displayId} {finding.question}
          </h2>
          <p>
            {finding.classification} · {finding.delivery === "notify" ? "priority" : "ordinary"} · {finding.status} · {finding.topics.map(({ name }) => name).join(", ") || "no Topic"} ·{" "}
            <Time at={finding.publishedAt} />
          </p>
          {/* Opening a Ticket marks nothing. A product screen would send this when it opens one. */}
          <button type="button" disabled={mark.isPending} onClick={() => mark.mutate({ body: { ticketIds: [id], read: !finding.isRead } })}>
            Mark as {finding.isRead ? "unread" : "read"}
          </button>
          <Failure error={mark.error} />
          <p>{reason}</p>
          <p>
            Asked by <Actor actor={finding.proposer} /> in{" "}
            <To view="analysis" id={judgment.operationId}>
              {judgment.displayId}
            </To>
          </p>
          <h3>Evidence</h3>
          <ul aria-label="Evidence">
            {cited.map(({ ref, roles, belief, isActive, sources }) => (
              <li key={beliefKey(ref)}>
                <BeliefLink to={ref}>{belief?.claim ?? "This record cannot be found."}</BeliefLink> · {roles.join(", ")} {!isActive && "· retired since"}{" "}
                {sources.map(source => (
                  <SourceLink key={`${source.ref.source_id} ${source.ref.locator}`} to={source.ref} location={source.location} />
                ))}
              </li>
            ))}
          </ul>
          <h3>Discussion</h3>
          <ol aria-label="Discussion">
            {/* A turn has no ID. Turns are only ever added at the end, so the position identifies one. */}
            {discussion.map((turn, index) => (
              <li key={index}>
                <Actor actor={turn.speaker} />, <Time at={turn.createdAt} />: {turn.text}{" "}
                {turn.references?.map(ref => (
                  <BeliefLink key={beliefKey(ref)} to={ref} />
                ))}
              </li>
            ))}
          </ol>
          {canComment && <Composer ticketId={id} cited={cited} />}
          {resolution && <Resolution ticketId={id} resolution={resolution} />}
          <Trace ticketId={id} />
        </article>
      )}
    </Answer>
  )
}

// It disappears once the Ticket is resolved, by whomever: a `conflict` fetches the Ticket again.
function Composer({ ticketId, cited }: { ticketId: string; cited: TicketDetail["cited"] }) {
  const { members } = useViewer()
  const [text, setText] = useState("")
  const [mentions, setMentions] = useState<string[]>([])
  const [reference, setReference] = useState("")
  const comment = useApiMutation("addComment")
  const resolve = useApiMutation("resolveTicket")
  const isBlocked = comment.isPending || resolve.isPending || text.trim() === ""
  const clear = () => {
    setText("")
    setMentions([])
    setReference("")
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const references = cited.map(({ ref }) => ref).filter(ref => beliefKey(ref) === reference)
    comment.mutate({ params: { ticketId }, body: { text, mentions, references } }, { onSuccess: clear })
  }
  return (
    <form aria-label="Composer" onSubmit={submit}>
      <label>
        Your words <textarea value={text} onChange={event => setText(event.target.value)} className="block w-full border" />
      </label>
      {members.map(({ id, name }) => (
        <label key={id}>
          <input
            type="checkbox"
            checked={mentions.includes(id)}
            onChange={event => setMentions(event.target.checked ? [...mentions, id] : mentions.filter(other => other !== id))}
          />{" "}
          @{name}{" "}
        </label>
      ))}
      <label>
        Cite{" "}
        <select value={reference} onChange={event => setReference(event.target.value)}>
          <option value="">nothing</option>
          {cited.map(({ ref, displayId }) => (
            <option key={beliefKey(ref)} value={beliefKey(ref)}>
              {displayId}
            </option>
          ))}
        </select>
      </label>{" "}
      <button type="submit" disabled={isBlocked}>
        Comment
      </button>{" "}
      <button type="button" disabled={isBlocked} onClick={() => resolve.mutate({ params: { ticketId }, body: { conclusion: text } })}>
        Resolve for good
      </button>
      <Failure error={comment.error ?? resolve.error} />
    </form>
  )
}

const OUTCOME = {
  pending: "The conclusion waits to be read.",
  admitted: "The conclusion was recorded.",
  empty: "The conclusion was read and holds no assertion.",
  failed: "The conclusion could not be processed.",
}

type ResolutionProps = { ticketId: string; resolution: NonNullable<TicketDetail["resolution"]> }

function Resolution({ ticketId, resolution: { resolver, conclusion, resolvedAt, processing } }: ResolutionProps) {
  const retry = useApiMutation("retryResolution")
  return (
    <section aria-label="Resolution">
      <h3>Resolution</h3>
      <p>
        <Actor actor={resolver} />, <Time at={resolvedAt} />: {conclusion}
      </p>
      <p data-processing={processing.state}>
        {OUTCOME[processing.state]} {processing.lastFailure?.message} Attempts: {processing.attempts}.
      </p>
      {processing.canRetry && (
        <button type="button" disabled={retry.isPending} onClick={() => retry.mutate({ params: { ticketId } })}>
          Try again
        </button>
      )}
      <Failure error={retry.error} />
      <ul aria-label="Recorded Beliefs">
        {processing.beliefs.map(({ ref, belief }) => (
          <li key={beliefKey(ref)}>
            <BeliefLink to={ref}>{belief && `${belief.subject}: ${belief.claim} (${belief.scope})`}</BeliefLink>
          </li>
        ))}
      </ul>
      {processing.sources.map(source => (
        <SourceLink key={source.source_id} to={source} location="Transcript" />
      ))}
    </section>
  )
}

function Trace({ ticketId }: { ticketId: string }) {
  const trace = useApiQuery("getTicketTrace", { params: { ticketId } })
  return (
    <section aria-label="Trace">
      <h3>Trace</h3>
      <Answer query={trace}>
        {({ nodes, sources, review, reuse, usage, missing }) => (
          <>
            <h4>Evidence down to the sources</h4>
            <ul aria-label="Evidence graph">
              {nodes.map(({ ref, belief, premises, sources: refs }) => (
                <li key={beliefKey(ref)}>
                  <BeliefLink to={ref}>{belief?.claim}</BeliefLink> rests on{" "}
                  {premises.map(premise => (
                    <BeliefLink key={beliefKey(premise)} to={premise} />
                  ))}{" "}
                  {refs.map(source => (
                    <SourceLink
                      key={`${source.source_id} ${source.locator}`}
                      to={source}
                      location={sources.find(({ ref }) => ref.source_id === source.source_id)?.source?.origin.location}
                    />
                  ))}
                </li>
              ))}
            </ul>
            <p>
              Reviewed {review.at && <Time at={review.at} />}: {review.reason ?? "no reason was recorded"}
            </p>
            <h4>Later use of the answer</h4>
            {reuse.length === 0 && <p>No later judgment has used it.</p>}
            <ul aria-label="Reuse">
              {reuse.map(({ operationId, resultIndex, judgmentDisplayId, belief, assessment, headline, recordedAt }) => (
                <li key={`${operationId} ${resultIndex} ${beliefKey(belief)}`}>
                  <To view="analysis" id={operationId}>
                    {judgmentDisplayId}
                  </To>{" "}
                  used <BeliefLink to={belief} /> for: {headline} · {assessment ?? "no statement on alignment"} · <Time at={recordedAt} />
                </li>
              ))}
            </ul>
            <Usage usage={usage} />
            {missing.length > 0 && <p role="alert">Not found: {missing.map(({ what, id }) => `${what} ${id}`).join(", ")}</p>}
          </>
        )}
      </Answer>
    </section>
  )
}
