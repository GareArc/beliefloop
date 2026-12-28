import { Link } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { type ActorRef, beliefKey, type BeliefRef, type SourceRef } from "@beliefloop/contracts"
import { type BeliefSummary, displayId, type FindingSummary, type ModelUsageView } from "@beliefloop/contracts/http"
import { ApiRequestError } from "@/api/client"
import { useViewer } from "@/api/hooks"
import type { HarnessSearch } from "@/harness/search"

export function To({ children, ...search }: HarnessSearch & { children: ReactNode }) {
  return (
    <Link to="/harness" search={search} className="underline">
      {children}
    </Link>
  )
}

export function Failure({ error }: { error: Error | null }) {
  if (!error) return null
  const code = error instanceof ApiRequestError ? `${error.code}${error.retryable ? ", can be tried again" : ""}` : error.name
  return (
    <p role="alert" className="text-destructive">
      {error.message} ({code})
    </p>
  )
}

// The three states of a read. An answer that is there stays while a later poll fails.
export function Answer<T>({ query: { data, error }, children }: { query: { data: T | undefined; error: Error | null }; children: (data: T) => ReactNode }) {
  return (
    <>
      <Failure error={error} />
      {data === undefined ? !error && <p>Loading</p> : children(data)}
    </>
  )
}

export const Time = ({ at }: { at: string }) => <time dateTime={at}>{new Date(at).toLocaleString()}</time>

// A person has a name in the directory. Any other actor is a role of the system.
export function Actor({ actor: { kind, id } }: { actor: ActorRef }) {
  const { nameOf } = useViewer()
  return <>{kind === "human" ? nameOf(id) : `System (${kind})`}</>
}

export function BeliefLink({ to, children }: { to: BeliefRef; children?: ReactNode }) {
  return (
    <To view="belief" id={beliefKey(to)}>
      {displayId("B", to.belief_id)} {children}
    </To>
  )
}

// `location` is where the capture came from. Without it only the label can be shown.
export function SourceLink({ to, location }: { to: SourceRef; location?: string | null }) {
  return (
    <To view="source" id={to.source_id} locator={to.locator}>
      {location ?? displayId("S", to.source_id)} {to.locator && `· ${to.locator}`}
    </To>
  )
}

export const BeliefRow = ({ belief }: { belief: BeliefSummary }) => (
  <li>
    <BeliefLink to={belief.ref}>{belief.claim}</BeliefLink> · {belief.kind} · {belief.state} · {belief.origins.join(", ") || "rests on other Beliefs"}
  </li>
)

export const FindingRow = ({ finding }: { finding: FindingSummary }) => (
  <li data-ticket={finding.id} data-read={finding.isRead}>
    <To view="ticket" id={finding.id}>
      {finding.displayId} {finding.question}
    </To>{" "}
    · {finding.isRead ? "read" : "unread"} · {finding.classification} · {finding.delivery === "notify" ? "priority" : "ordinary"} · {finding.status}
    {finding.processing && ` (${finding.processing})`} · {finding.topics.map(({ name }) => name).join(", ") || "no Topic"} · {finding.commentCount} comments ·{" "}
    <Time at={finding.publishedAt} />
  </li>
)

// Never one number where a part of it is not known.
const tokens = ({ known, unknownCalls }: ModelUsageView["inputTokens"]) => (unknownCalls > 0 ? `${known} + unknown (${unknownCalls} calls)` : String(known))

export const Usage = ({ usage }: { usage: ModelUsageView[] }) => (
  <table>
    <caption>Model usage</caption>
    <thead>
      <tr>
        {["Model", "Purpose", "Calls", "Failed", "Input", "Cached", "Output"].map(name => (
          <th key={name}>{name}</th>
        ))}
      </tr>
    </thead>
    <tbody>
      {usage.map(row => (
        <tr key={`${row.model} ${row.purpose}`}>
          <td>{row.model}</td>
          <td>{row.purpose ?? "unknown"}</td>
          <td>{row.calls}</td>
          <td>{row.failed}</td>
          <td>{tokens(row.inputTokens)}</td>
          <td>{tokens(row.cachedInputTokens)}</td>
          <td>{tokens(row.outputTokens)}</td>
        </tr>
      ))}
    </tbody>
  </table>
)

export function More({ query }: { query: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage(): unknown } }) {
  if (!query.hasNextPage) return null
  return (
    <button type="button" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
      More
    </button>
  )
}

type ChoiceProps<T> = { label: string; value: T | undefined; options: readonly T[]; onChange: (value: T | undefined) => void }

export function Choice<T extends string>({ label, value, options, onChange }: ChoiceProps<T>) {
  return (
    <label>
      {label}{" "}
      <select value={value ?? ""} onChange={event => onChange(options.find(option => option === event.target.value))}>
        <option value="">any</option>
        {options.map(option => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </label>
  )
}
