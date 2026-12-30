import {
  type IngestionCounts,
  type IngestionProgress,
  type Material,
  type MemberRole,
  type PullRequestView,
  type RepositoryView,
  PERMISSIONS,
} from "@beliefloop/contracts/http"
import { EXAMPLES, NAMED_EXAMPLES } from "@beliefloop/contracts/http/examples"
import { QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router"
import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest"
import { createAppRouter } from "@/router"
import { apiErrorResponse, type ContractFetchController, installContractFetch, type MockEndpointKey } from "../helpers/contract-fetch"
import { createTestQueryClient } from "../helpers/render"

const example = <T,>(name: keyof typeof EXAMPLES) => EXAMPLES[name].response as unknown as T
const repository = example<{ repositories: RepositoryView[] }>("listRepositories").repositories[0]!
const material = NAMED_EXAMPLES.readMaterial!.responses!.pullRequest!.value as unknown as Material
const progress = example<IngestionProgress>("getIngestionProgress")
const viewer = example<{ member: object }>("getSession")
const sessionOf = (role: MemberRole) => ({
  ...viewer,
  member: { ...viewer.member, role },
  permissions: PERMISSIONS[role],
  setupCompletedAt: "2026-12-01T00:00:00.000Z",
  onboardedAt: "2026-12-01T00:00:00.000Z",
})

async function open(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }))
  await router.load()
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, user }
}

const connectDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "Connect repository" }))
  await user.type(await screen.findByLabelText("Or enter its name"), "acme/reports")
  await user.click(screen.getByRole("button", { name: "Continue" }))
  await screen.findByText(/Access verified/)
  return screen.getByRole("dialog")
}

describe("Data sources (real app router)", () => {
  let mock: ContractFetchController
  const sent: { name: string; body: unknown }[] = []
  // Notes what was written, and answers with the example.
  const record = (name: MockEndpointKey, respond: () => Response) =>
    mock.setHandler(name, ({ body }) => {
      sent.push({ name, body })
      return respond()
    })
  const answer = (name: MockEndpointKey, body: unknown) => mock.setHandler(name, () => Response.json(body))

  beforeAll(() => {
    mock = installContractFetch()
  })
  beforeEach(() => {
    sent.length = 0
    answer("getSession", sessionOf("admin"))
    mock.setHandler("listRepositories", ({ query }) => Response.json({ repositories: query.archived === "true" ? [] : [repository] }))
    answer("inspectRepository", { ...example<object>("inspectRepository"), repository: "acme/reports", subscription: null, collectsDefaultBranch: true })
    record("addRepository", () => Response.json({ ...repository, repository: "acme/reports" }))
  })
  afterEach(() => mock.reset())
  afterAll(() => mock.restore())

  test("a repository is connected with the scope that was confirmed", async () => {
    const { user } = await open("/sources/github")
    const dialog = await connectDialog(user)
    await user.click(within(dialog).getByRole("radio", { name: "Last 30 days" }))
    const review = within(dialog).getByRole("table", { name: "Review" })
    expect(
      within(review)
        .getAllByRole("cell")
        .map(cell => cell.textContent),
    ).toEqual(["acme/reports", "Last 30 days", "On"])
    expect(within(dialog).getByText(/is not known before GitHub was read/)).toBeInTheDocument()

    await user.click(within(dialog).getByRole("button", { name: "Connect repository" }))
    await waitFor(() => expect(sent).toHaveLength(1))
    const body = sent[0]!.body as { history: { since: string } }
    expect(body).toEqual({ repository: "acme/reports", continuousSync: true, history: { since: expect.any(String) } })
    expect(Math.round((Date.now() - Date.parse(body.history.since)) / 86_400_000)).toBe(30)
  })

  test("future changes only sends no period, and without sync there would be nothing to collect", async () => {
    const { user } = await open("/sources/github")
    const dialog = await connectDialog(user)
    const connect = within(dialog).getByRole("button", { name: "Connect repository" })
    const sync = within(dialog).getByRole("switch", { name: "Continuous sync" })
    await user.click(sync)
    expect(connect).toBeDisabled()
    expect(within(dialog).getByText(/Otherwise nothing would be collected/)).toBeInTheDocument()
    await user.click(sync)
    await user.click(connect)
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([{ repository: "acme/reports", continuousSync: true }]))
  })

  test("a repository that the token may not see cannot be connected", async () => {
    answer("inspectRepository", {
      ...example<object>("inspectRepository"),
      repository: "acme/reports",
      subscription: null,
      reason: "not_found",
      meaning: "GitHub does not know this repository, or the token may not see it.",
      remote: null,
      collectsDefaultBranch: null,
    })
    const { user } = await open("/sources/github")
    await user.click(await screen.findByRole("button", { name: "Connect repository" }))
    await user.type(await screen.findByLabelText("Or enter its name"), "acme/reports")
    await user.click(screen.getByRole("button", { name: "Continue" }))
    const dialog = screen.getByRole("dialog")
    expect(await within(dialog).findByText(/GitHub does not know this repository/)).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: "Connect repository" })).toBeDisabled()
  })

  test("one pull request is previewed first, and only a second step imports it", async () => {
    record("readMaterial", () => Response.json(material))
    record("importPullRequest", () => Response.json(EXAMPLES.importPullRequest.response))
    const { user } = await open("/sources/github")
    await user.click(await screen.findByRole("button", { name: "Import a pull request" }))
    const dialog = screen.getByRole("dialog")
    const address = within(dialog).getByLabelText(/Pull request address/)
    await user.type(address, "https://github.com/acme/toolkit")
    await user.click(within(dialog).getByRole("button", { name: "Preview" }))
    expect(within(dialog).getByText(/Paste the address of one pull request/)).toBeInTheDocument()
    expect(sent).toEqual([])

    await user.clear(address)
    await user.type(address, "https://github.com/acme/toolkit/pull/57")
    await user.click(within(dialog).getByRole("button", { name: "Preview" }))
    expect(await within(dialog).findByText(material.title)).toBeInTheDocument()
    expect(within(dialog).getByText("This pull request only")).toBeInTheDocument()
    expect(sent.map(({ name }) => name)).toEqual(["readMaterial"])

    await user.click(within(dialog).getByRole("button", { name: "Import as evidence" }))
    await waitFor(() => expect(sent).toHaveLength(2))
    // The revision that was shown, and no repository, period or sync.
    expect(sent[1]).toEqual({ name: "importPullRequest", body: { url: material.origin.url, headRevision: material.pullRequest!.headRevision } })
  })

  test("a pull request that cannot be evidence says why and offers no import", async () => {
    const unmerged = NAMED_EXAMPLES.readMaterial!.responses!.open!.value as unknown as Material
    answer("readMaterial", unmerged)
    const { user } = await open("/sources/github")
    await user.click(await screen.findByRole("button", { name: "Import a pull request" }))
    await user.type(screen.getByLabelText(/Pull request address/), "https://github.com/acme/toolkit/pull/57")
    await user.click(screen.getByRole("button", { name: "Preview" }))
    expect(await screen.findByText(unmerged.pullRequest!.importRefusal!)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Import as evidence" })).toBeDisabled()
  })

  test("one that was found and waits in a disabled repository can be asked for alone", async () => {
    const known = NAMED_EXAMPLES.readMaterial!.responses!.known!.value as unknown as Material
    const found = known.pullRequest!.record!
    const waiting = (reason: "disabled" | "queued") => ({
      ...known,
      pullRequest: { ...known.pullRequest!, record: { ...found, status: { state: "waiting", reason, until: null } } },
    })
    const { user } = await open("/sources/github")
    const preview = async () => {
      await user.click(await screen.findByRole("button", { name: "Import a pull request" }))
      await user.type(screen.getByLabelText(/Pull request address/), "https://github.com/acme/toolkit/pull/57")
      await user.click(screen.getByRole("button", { name: "Preview" }))
      await screen.findByText(known.title)
    }
    answer("readMaterial", waiting("queued"))
    await preview()
    expect(screen.getByRole("button", { name: "Open its progress" })).toBeInTheDocument()
    await user.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Close" }).at(-1)!)
    answer("readMaterial", waiting("disabled"))
    await preview()
    expect(screen.getByRole("button", { name: "Import as evidence" })).toBeEnabled()
    await user.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Close" }).at(-1)!)

    // A failed one is retried after that. Without the request the disabled repository holds it.
    const failed = (allowedActions: string[]) => ({
      ...known,
      pullRequest: { ...known.pullRequest!, record: { ...found, status: { state: "failed", reason: "failed", until: null }, allowedActions } },
    })
    answer("readMaterial", failed([]))
    await preview()
    expect(screen.getByRole("button", { name: "Open its progress" })).toBeInTheDocument()
    await user.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Close" }).at(-1)!)
    cleanup()
    mock.setHandler("listRepositories", ({ query }) =>
      Response.json({ repositories: query.archived === "true" ? [] : [{ ...repository, repository: found.repository, enabled: false }] }),
    )
    const again = await open("/sources/github")
    await again.user.click(await screen.findByRole("button", { name: "Import a pull request" }))
    await again.user.type(screen.getByLabelText(/Pull request address/), "https://github.com/acme/toolkit/pull/57")
    await again.user.click(screen.getByRole("button", { name: "Preview" }))
    expect(await screen.findByText(/Only this pull request can be retried/)).toBeInTheDocument()
    answer("importPullRequest", { pullRequest: failed(["retry"]).pullRequest.record, isNew: false })
    await again.user.click(screen.getByRole("button", { name: "Allow its retry" }))
    expect(await screen.findByText(/can be retried now/)).toBeInTheDocument()
  })

  test("a repository of which only one pull request was imported can still be followed", async () => {
    answer("inspectRepository", {
      ...example<object>("inspectRepository"),
      repository: "acme/reports",
      subscription: { enabled: true, continuousSync: false, archivedAt: null },
      collectsDefaultBranch: true,
    })
    const { user } = await open("/sources/github")
    const dialog = await connectDialog(user)
    expect(within(dialog).getByText(/are here already/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "Connect repository" }))
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([{ repository: "acme/reports", continuousSync: true }]))
  })

  test("a period of a connected repository can have an end", async () => {
    record("backfillRepository", () => Response.json(repository))
    const { user } = await open(`/sources/github?repository=${repository.repository}`)
    await user.click(await screen.findByRole("button", { name: "Import a period" }))
    await user.click(await screen.findByRole("radio", { name: "Custom range" }))
    await user.type(screen.getByLabelText(/First day/), "2026-01-01")
    await user.type(screen.getByLabelText(/Last day/), "2026-01-31")
    await user.click(screen.getByRole("button", { name: "Import period" }))
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([{ since: "2026-01-01T00:00:00.000Z", until: "2026-01-31T23:59:59.999Z" }]))
  })

  test("continuous sync is switched without touching anything else", async () => {
    record("setRepository", () => Response.json({ ...repository, continuousSync: false }))
    const { user } = await open("/sources/github")
    await user.click(await screen.findByLabelText(`Actions for ${repository.repository}`))
    const sync = await screen.findByRole("menuitemcheckbox", { name: /^Continuous sync/ })
    expect(sync).toBeChecked()
    expect(sync).toHaveTextContent("imports of the past still go on")
    await user.click(sync)
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([{ continuousSync: false }]))
    expect(await screen.findByText(/is no longer synced. Imports go on/)).toBeInTheDocument()
  })

  test("the opened repository shows its sync as a setting, and says when it is disabled", async () => {
    record("setRepository", () => Response.json({ ...repository, enabled: false }))
    const shown = (over: Partial<RepositoryView>) =>
      mock.setHandler("listRepositories", ({ query }) => Response.json({ repositories: query.archived === "true" ? [] : [{ ...repository, ...over }] }))
    shown({
      enabled: false,
      continuousSync: false,
      status: { state: "disabled", reason: "disabled", until: null },
      allowedActions: ["enable", "enable_sync", "archive"],
    })
    const { user } = await open(`/sources/github?repository=${repository.repository}`)
    const drawer = await screen.findByRole("dialog", { name: repository.repository })
    const sync = await within(drawer).findByRole("switch", { name: "Continuous sync" })
    expect(sync).not.toBeChecked()
    expect(within(drawer).getByText(/Sync and waiting imports are paused/)).toBeInTheDocument()
    await user.click(sync)
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([{ continuousSync: true }]))
    expect(within(drawer).getByText("Takes effect once the repository is enabled.")).toBeInTheDocument()
    expect(await screen.findByText(/Continuous sync is on for .*, which stays disabled/)).toBeInTheDocument()
    await waitFor(() => expect(within(drawer).getByRole("button", { name: "Enable" })).toBeEnabled())
    await user.click(within(drawer).getByRole("button", { name: "Enable" }))
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([{ continuousSync: true }, { enabled: true }]))
  })

  test("disabling, archiving and restoring say what happens to what waits and to the Beliefs", async () => {
    const archived: RepositoryView = {
      ...repository,
      enabled: false,
      archivedAt: "2026-12-02T00:00:00.000Z",
      status: { state: "disabled", reason: "archived", until: null },
      allowedActions: ["restore"],
    }
    let isArchived = false
    mock.setHandler("listRepositories", ({ query }) =>
      Response.json({
        repositories: (query.archived === "true") === isArchived ? [isArchived ? archived : { ...repository, allowedActions: ["disable", "archive"] }] : [],
      }),
    )
    record("setRepository", () => Response.json({ ...repository, enabled: false }))
    record("archiveRepository", () => {
      isArchived = true
      return Response.json(archived)
    })
    record("restoreRepository", () => Response.json({ ...archived, archivedAt: null }))
    const { user } = await open("/sources/github")
    const menu = async () => user.click(await screen.findByLabelText(`Actions for ${repository.repository}`))

    await menu()
    expect(screen.getByRole("menuitem", { name: /^Archive repository/ })).toHaveTextContent("Beliefs stay")
    const disable = screen.getByRole("menuitem", { name: /^Disable repository/ })
    expect(disable).toHaveTextContent("Pauses sync and every waiting import. Beliefs stay.")
    await user.click(disable)
    expect(await screen.findByText(/Sync and imports are paused/)).toBeInTheDocument()

    await menu()
    await user.click(await screen.findByRole("menuitem", { name: /^Archive repository/ }))
    const dialog = await screen.findByRole("alertdialog")
    expect(dialog).toHaveTextContent("every waiting import is paused")
    expect(dialog).toHaveTextContent("stays disabled until you enable it")
    await user.click(within(dialog).getByRole("button", { name: "Archive repository" }))

    await user.click(await screen.findByRole("radio", { name: /^Archived/ }))
    await user.click(await screen.findByRole("button", { name: "Restore" }))
    expect(await screen.findByText(/It stays disabled until you enable it/)).toBeInTheDocument()
    expect(sent.map(({ name }) => name)).toEqual(["setRepository", "archiveRepository", "restoreRepository"])
  })

  test("a link opens the repository, and closing it cleans the address", async () => {
    const { user, router } = await open(`/sources/github?repository=${repository.repository}`)
    const drawer = await screen.findByRole("dialog", { name: repository.repository })
    expect(await within(drawer).findByText(/Continuous sync on, every/)).toBeInTheDocument()
    await user.click(within(drawer).getByRole("button", { name: /close/i }))
    await waitFor(() => expect(router.state.location.search).toEqual({}))
    expect(router.state.location.pathname).toBe("/sources/github")
  })

  test("only the failed pull request is retried", async () => {
    const listed = example<{ items: PullRequestView[] }>("listPullRequests").items[0]!
    const failed: PullRequestView = {
      ...listed,
      repository: repository.repository,
      number: 7,
      title: "The one that failed",
      status: { state: "failed", reason: "failed", until: null },
      allowedActions: ["retry"],
      processing: {
        ...listed.processing,
        state: "failed",
        canRetry: true,
        failure: { code: "invalid_input", message: "The diff is larger than GitHub returns", retryable: false },
      },
    }
    answer("listPullRequests", { ...EXAMPLES.listPullRequests.response, items: [failed] })
    const retried: Record<string, string>[] = []
    mock.setHandler("retryPullRequest", ({ params }) => {
      retried.push(params)
      return Response.json(failed)
    })
    const { user } = await open(`/sources/github?repository=${repository.repository}`)
    expect(await screen.findByText("The diff is larger than GitHub returns")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /^Retry/ }))
    await waitFor(() => expect(retried).toEqual([expect.objectContaining({ number: "7" })]))
  })

  test("the progress tells what waits for a person from what failed", async () => {
    const none = Object.fromEntries(Object.keys(progress.total).map(key => [key, 0])) as IngestionCounts
    answer("getIngestionProgress", {
      ...progress,
      paidCalls: "awaiting_start",
      total: { ...none, accepted: 5, awaitingAuthorization: 3, empty: 1, failed: 1 },
      documents: { ...none, accepted: 1, awaitingAuthorization: 1 },
      repositories: [],
    })
    await open("/sources/github")
    const summary = await screen.findByRole("group", { name: "Pull requests in this workspace" })
    expect(summary).toHaveTextContent("4 pull requests accepted")
    expect(summary).toHaveTextContent("2 waiting for paid-call authorization")
    expect(summary).toHaveTextContent("1 read without Beliefs")
    expect(summary).toHaveTextContent("1 failed")
    expect(screen.getByRole("link", { name: "Review in Runtime" })).toHaveAttribute("href", "/settings/runtime")
  })

  test("a member sees sources and progress and can change nothing", async () => {
    answer("getSession", sessionOf("member"))
    // The server offers a member no action.
    answer("listRepositories", { repositories: [{ ...repository, allowedActions: [] }] })
    await open("/sources/github")
    expect(await screen.findByRole("group", { name: "Pull requests in this workspace" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Connect repository" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Import a pull request" })).toBeNull()
    for (const name of [/^Sync/, /^Check/]) expect(screen.queryByRole("button", { name })).toBeNull()
  })

  test("a document is previewed without being taken in, and then submitted", async () => {
    record("previewDocument", () => Response.json(EXAMPLES.previewDocument.response))
    record("addDocument", () => Response.json(EXAMPLES.addDocument.response))
    const { user } = await open("/sources/documents")
    await user.click(await screen.findByRole("button", { name: "Add document" }))
    await user.type(await screen.findByLabelText(/Document name/), "rules.md")
    await user.click(screen.getByRole("tab", { name: /paste/i }))
    await user.type(screen.getByLabelText(/Document text/), "Uploads are limited.")
    await user.click(screen.getByRole("button", { name: "Preview" }))
    expect(await screen.findByText("Capture preview")).toBeInTheDocument()
    expect(sent.map(({ name }) => name)).toEqual(["previewDocument"])
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add document" }))
    await waitFor(() => expect(sent.map(({ name }) => name)).toEqual(["previewDocument", "addDocument"]))
  })

  test("a refused import keeps the preview and shows the reason", async () => {
    answer("readMaterial", material)
    mock.setHandler("importPullRequest", () => apiErrorResponse(409, "conflict", "The pull request changed since it was shown"))
    const { user } = await open("/sources/github")
    await user.click(await screen.findByRole("button", { name: "Import a pull request" }))
    await user.type(screen.getByLabelText(/Pull request address/), "https://github.com/acme/toolkit/pull/57")
    await user.click(screen.getByRole("button", { name: "Preview" }))
    await user.click(await screen.findByRole("button", { name: "Import as evidence" }))
    expect(await screen.findByText(/changed since it was shown/)).toBeInTheDocument()
    expect(screen.getByText(material.title)).toBeInTheDocument()
  })
})
