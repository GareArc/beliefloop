import { useSearch } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { Authentication, BeliefKeyParam } from "@beliefloop/contracts/http"
import { signInUrl, signOut } from "@/api/client"
import { useApiQuery, useViewer } from "@/api/hooks"
import { ModeBanner } from "@/components/mode-banner"
import { Activity, Analyses, Analysis, Search, Topics } from "@/harness/analysis"
import { Findings, Inbox } from "@/harness/findings"
import { Documents, DocumentVersion, Pull, Repositories } from "@/harness/intake"
import { BeliefPage, Knowledge, SourcePage } from "@/harness/knowledge"
import { Failure, To } from "@/harness/parts"
import type { HarnessSearch } from "@/harness/search"
import { Ticket } from "@/harness/ticket"

const MENU = [
  ["inbox", "Inbox"],
  ["findings", "All findings"],
  ["knowledge", "Knowledge"],
  ["analyses", "Analyses"],
  ["topics", "Topics"],
  ["activity", "Activity"],
  ["search", "Search"],
  ["repositories", "Repositories"],
  ["documents", "Documents"],
] as const

function viewOf({ view, id, locator, number }: HarnessSearch): ReactNode {
  const beliefRef = BeliefKeyParam.safeParse(id)
  if (view === "inbox") return <Inbox />
  if (view === "findings") return <Findings key={id} topic={id} />
  if (view === "knowledge") return <Knowledge />
  if (view === "analyses") return <Analyses />
  if (view === "topics") return <Topics />
  if (view === "activity") return <Activity />
  if (view === "search") return <Search />
  if (view === "repositories") return <Repositories />
  if (view === "documents") return <Documents />
  if (view === "belief" && beliefRef.success) return <BeliefPage at={beliefRef.data} />
  // The key drops a half-written comment and the error of a write when another record is opened.
  if (view === "ticket" && id) return <Ticket key={id} id={id} />
  if (view === "source" && id) return <SourcePage id={id} locator={locator} />
  if (view === "analysis" && id) return <Analysis id={id} />
  if (view === "pull" && id && number) return <Pull repository={id} number={number} />
  if (view === "document" && id && number) return <DocumentVersion document={id} version={number} />
  return <p role="alert">This link names no record.</p>
}

// Shows the operations of the API against whatever server runs, apart from the administration of members, the setup and
// the status. It is a tool to check the integration and to copy hooks from, and it is not the product. The screens live
// in `web/src/features`.
export function Harness() {
  const search = useSearch({ from: "/harness" })
  const { member, members, groups, isSignedOut, select } = useViewer()
  const session = useApiQuery("getSession")
  const inbox = useApiQuery("countFindings", { query: { delivery: "notify" } })
  const pinned = useApiQuery("listTopics", { query: { pinned: true } })
  return (
    <div className="mx-auto max-w-5xl space-y-3 p-4 text-sm [&_h2]:font-semibold [&_h3]:mt-2 [&_h3]:font-medium [&_input]:border [&_li]:my-1 [&_select]:border [&_td]:pr-4 [&_th]:pr-4 [&_th]:text-left [&_button]:border [&_button]:px-2 [&_button:disabled]:opacity-50">
      <ModeBanner />
      <header>
        <h1>Integration harness, not the product</h1>
        {isSignedOut && (
          <p>
            <a href={signInUrl("/harness")}>Sign in with Google</a> {search.signInError}
          </p>
        )}
        {session.data && !isSignedOut && (
          <p>
            <span aria-label="Signed in">
              {member?.name}, {member?.role}
            </span>{" "}
            <button type="button" onClick={() => signOut().then(() => location.reload())}>
              Sign out
            </button>
          </p>
        )}
        {session.data?.authentication === Authentication.Simulated && (
          <label>
            Simulated member{" "}
            <select value={member?.id ?? ""} onChange={event => select(event.target.value)}>
              {members.map(({ id, name, title, groupIds }) => (
                <option key={id} value={id}>
                  {[name, title, ...groups.filter(group => groupIds.includes(group.id)).map(group => group.name)].filter(Boolean).join(" · ")}
                </option>
              ))}
            </select>
          </label>
        )}
        <Failure error={session.error} />
        <nav aria-label="Surfaces">
          {MENU.map(([view, name]) => (
            <span key={view}>
              <To view={view}>{name}</To> {view === "inbox" && inbox.data && <output aria-label="Unread priority findings">{inbox.data.unread}</output>}{" "}
            </span>
          ))}
        </nav>
        <p>
          Pinned:{" "}
          {pinned.data?.items.map(({ id, name }) => (
            <To key={id} view="findings" id={id}>
              {name}
            </To>
          ))}
        </p>
      </header>
      <main>{viewOf(search)}</main>
    </div>
  )
}
