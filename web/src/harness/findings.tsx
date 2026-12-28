import { useState } from "react"
import { Classification, ReviewDelivery } from "@beliefloop/contracts"
import { FindingSort, FindingStatus } from "@beliefloop/contracts/http"
import type { ApiInput } from "@/api/client"
import { useApiMutation, useApiQuery, usePagedApiQuery, useViewer } from "@/api/hooks"
import { Answer, Choice, Failure, FindingRow, More } from "@/harness/parts"

type Filters = NonNullable<ApiInput<"countFindings">["query"]>

// The list and the counts take the same filters, so they always speak about the same findings.
function FindingList({ filters, sort }: { filters: Filters; sort?: FindingSort }) {
  const list = usePagedApiQuery("listFindings", { query: { ...filters, sort, limit: 20 } }, { keepPrevious: true })
  const counts = useApiQuery("countFindings", { query: filters }, { keepPrevious: true })
  const mark = useApiMutation("markFindings")
  const unread = list.items?.filter(({ isRead }) => !isRead).map(({ id }) => id) ?? []
  return (
    <>
      <Answer query={counts}>
        {({ total, unread, priority, open, resolved, difference, openQuestion }) => (
          <p>
            {total} findings, {unread} unread, {priority} priority, {open} open, {resolved} resolved, {difference} differences, {openQuestion} open questions
          </p>
        )}
      </Answer>
      <button type="button" disabled={unread.length === 0 || mark.isPending} onClick={() => mark.mutate({ body: { ticketIds: unread, read: true } })}>
        Mark all shown as read
      </button>
      <Failure error={mark.error} />
      <Answer query={{ data: list.items, error: list.error }}>
        {items =>
          items.length === 0 ? (
            <p>No finding passes these filters.</p>
          ) : (
            <ul aria-label="Findings">
              {items.map(finding => (
                <FindingRow key={finding.id} finding={finding} />
              ))}
            </ul>
          )
        }
      </Answer>
      <More query={list} />
    </>
  )
}

export function Inbox() {
  const [onlyUnread, setOnlyUnread] = useState(false)
  return (
    <section>
      <h2>Inbox</h2>
      <label>
        <input type="checkbox" checked={onlyUnread} onChange={event => setOnlyUnread(event.target.checked)} /> only unread
      </label>
      <FindingList filters={{ delivery: "notify", ...(onlyUnread && { unread: true }) }} />
    </section>
  )
}

export function Findings({ topic }: { topic?: string }) {
  const { members } = useViewer()
  const [filters, setFilters] = useState<Filters>({ topic })
  const [sort, setSort] = useState<FindingSort>()
  const set = (change: Filters) => setFilters(present => ({ ...present, ...change }))
  return (
    <section>
      <h2>All findings</h2>
      <label>
        Words <input type="search" onChange={event => set({ text: event.target.value.trim() || undefined })} />
      </label>{" "}
      <Choice label="Delivery" value={filters.delivery} options={Object.values(ReviewDelivery)} onChange={delivery => set({ delivery })} />{" "}
      <Choice label="Class" value={filters.classification} options={Object.values(Classification)} onChange={classification => set({ classification })} />{" "}
      <Choice label="Status" value={filters.status} options={Object.values(FindingStatus)} onChange={status => set({ status })} />{" "}
      <Choice label="Person" value={filters.participant} options={members.map(({ id }) => id)} onChange={participant => set({ participant })} />{" "}
      <Choice label="Sort" value={sort} options={Object.values(FindingSort)} onChange={setSort} />{" "}
      <label>
        <input type="checkbox" onChange={event => set({ untagged: event.target.checked || undefined })} /> without a Topic
      </label>
      {filters.topic && (
        <p>
          Only Topic {filters.topic}.{" "}
          <button type="button" onClick={() => set({ topic: undefined })}>
            Show all
          </button>
        </p>
      )}
      <FindingList filters={filters} sort={sort} />
    </section>
  )
}
