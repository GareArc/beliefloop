import { OperationalState, PaidCallsPauseKind, Permission, type SystemStatus } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest"
import { createAppRouter } from "@/router"
import { useUiStore } from "@/store/ui"
import { type ContractFetchController, installContractFetch } from "../helpers/contract-fetch"
import { createTestQueryClient } from "../helpers/render"

function makeObservingStatus(): SystemStatus {
  const base = structuredClone(EXAMPLES.getStatus.response)
  base.database.core = { state: OperationalState.Idle, reason: "ready", action: null }
  base.database.memory = { state: OperationalState.Idle, reason: "ready", action: null }
  base.model = { ...base.model, state: OperationalState.Idle, reason: "last_call_succeeded", action: null, isConfigured: true, providersWithoutKey: [] }
  base.github = { ...base.github, state: OperationalState.Idle, reason: "nothing_left", action: null, until: null }
  base.documents = { ...base.documents, state: OperationalState.Idle, reason: "nothing_left", action: null, until: null }
  base.pullRequests = {
    ...base.pullRequests,
    state: OperationalState.Idle,
    reason: "nothing_left",
    action: null,
    until: null,
    counts: { waiting: 0, retrying: 0, held: 0, running: 0, admitted: 1, empty: 0, failed: 0 },
  }
  base.conclusions = { ...base.conclusions, state: OperationalState.Idle, reason: "nothing_added", action: null, until: null }
  base.investigation = {
    ...base.investigation,
    state: OperationalState.Idle,
    reason: "nothing_left",
    action: null,
    until: null,
    counts: { waitingBeliefs: 0, waiting: 0, retrying: 0, running: 0, completed: 1, failed: 0 },
  }
  return base
}

function makeFreshStatus(): SystemStatus {
  const status = makeObservingStatus()
  const emptyCounts = { waiting: 0, retrying: 0, held: 0, running: 0, admitted: 0, empty: 0, failed: 0 }
  status.model = { ...status.model, state: OperationalState.Unknown, reason: "never_called", isConfigured: true, providersWithoutKey: [], lastCall: null }
  status.github = {
    ...status.github,
    state: OperationalState.Idle,
    reason: "nothing_added",
    lastActivityAt: null,
    repositories: { total: 0, enabled: 0, connected: 0, refused: 0, paused: 0, syncing: 0 },
  }
  status.documents = { ...status.documents, state: OperationalState.Idle, reason: "nothing_added", lastActivityAt: null, counts: { ...emptyCounts } }
  status.pullRequests = { ...status.pullRequests, state: OperationalState.Idle, reason: "nothing_added", lastActivityAt: null, counts: { ...emptyCounts } }
  status.conclusions = { ...status.conclusions, state: OperationalState.Idle, reason: "nothing_added", lastActivityAt: null, counts: { ...emptyCounts } }
  status.beliefs = { active: 0, retired: 0, lastActivityAt: null }
  status.investigation = {
    ...status.investigation,
    state: OperationalState.Idle,
    reason: "nothing_left",
    lastFinishedAt: null,
    counts: { waitingBeliefs: 0, waiting: 0, retrying: 0, running: 0, completed: 0, failed: 0 },
  }
  return status
}

async function renderWorkbench(initialPath: string) {
  const user = userEvent.setup()
  const queryClient = createTestQueryClient()
  const router = createAppRouter(createMemoryHistory({ initialEntries: [initialPath] }))
  await router.load()
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { ...view, router, queryClient, user }
}

describe("Workbench 9-state system status indicator & unread inbox notifications", () => {
  let mock: ContractFetchController
  const originalMatchMedia = window.matchMedia

  const installOnboardedSession = () => {
    mock.setHandler("getSession", () =>
      Response.json({
        ...EXAMPLES.getSession.response,
        onboardedAt: "2026-12-01T00:00:00.000Z",
      }),
    )
  }

  beforeAll(() => {
    mock = installContractFetch()
  })

  beforeEach(() => {
    installOnboardedSession()
  })

  afterEach(() => {
    mock.reset()
    window.matchMedia = originalMatchMedia
  })

  afterAll(() => {
    mock.restore()
  })

  test("moves system status out of sidebar into top-right indicator (observing / green) with last sync and popover navigation", async () => {
    mock.setHandler("getStatus", () => Response.json(makeObservingStatus()))

    const { user, queryClient, router } = await renderWorkbench("/knowledge")

    const indicator = await screen.findByRole("button", { name: "System status: Observing" })
    expect(indicator).toHaveAttribute("data-status-state", "observing")
    expect(indicator).toHaveAttribute("data-status-tone", "green")

    const sidebar = screen.getByRole("navigation", { name: "Workspace navigation" })
    expect(within(sidebar).queryByRole("button", { name: /system status/i })).not.toBeInTheDocument()

    await user.click(indicator)
    expect(await screen.findByText("Last synced")).toBeInTheDocument()

    await user.keyboard("{Escape}")
    await waitFor(() => {
      expect(screen.queryByText("Last synced")).not.toBeInTheDocument()
    })

    await user.click(indicator)
    await user.click(await screen.findByRole("link", { name: "Runtime settings" }))
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/runtime")
    })
    queryClient.clear()
  })

  test("renders gray waiting states (awaiting_sources, awaiting_model, paused with still-syncing sources)", async () => {
    // awaiting_sources
    mock.setHandler("getStatus", () => Response.json(makeFreshStatus()))
    const srcView = await renderWorkbench("/activity")
    const srcBtn = await screen.findByRole("button", { name: "System status: Waiting for initial sources" })
    expect(srcBtn).toHaveAttribute("data-status-state", "awaiting_sources")
    expect(srcBtn).toHaveAttribute("data-status-tone", "gray")
    await srcView.user.click(srcBtn)
    expect(await screen.findByRole("link", { name: "Add sources" })).toBeInTheDocument()
    srcView.unmount()
    srcView.queryClient.clear()

    // awaiting_model
    const modelMissing = makeFreshStatus()
    modelMissing.documents.state = OperationalState.Unconfigured
    modelMissing.documents.reason = "model_key_missing"
    modelMissing.documents.counts.waiting = 1
    modelMissing.model.state = OperationalState.Unconfigured
    modelMissing.model.reason = "model_key_missing"
    modelMissing.model.isConfigured = false
    modelMissing.model.providersWithoutKey = ["openai"]
    mock.setHandler("getStatus", () => Response.json(modelMissing))

    const modelView = await renderWorkbench("/activity")
    const modelBtn = await screen.findByRole("button", { name: "System status: Waiting for model setup" })
    expect(modelBtn).toHaveAttribute("data-status-state", "awaiting_model")
    expect(modelBtn).toHaveAttribute("data-status-tone", "gray")
    await modelView.user.click(modelBtn)
    expect(await screen.findByRole("link", { name: "Configure models" })).toBeInTheDocument()
    modelView.unmount()
    modelView.queryClient.clear()

    // paused (with GitHub still syncing)
    const paused = makeObservingStatus()
    paused.model.state = OperationalState.Paused
    paused.model.reason = "paused"
    paused.model.pauseKind = PaidCallsPauseKind.AdminPaused
    paused.investigation.state = OperationalState.Paused
    paused.investigation.reason = "paused"
    mock.setHandler("getStatus", () => Response.json(paused))

    const pausedView = await renderWorkbench("/activity")
    const pausedBtn = await screen.findByRole("button", { name: "System status: Paused" })
    expect(pausedBtn).toHaveAttribute("data-status-state", "paused")
    expect(pausedBtn).toHaveAttribute("data-status-tone", "gray")
    await pausedView.user.click(pausedBtn)
    expect(await screen.findByText("Paused scope")).toBeInTheDocument()
    expect(screen.getByText(/Still syncing normally/i)).toBeInTheDocument()
    pausedView.unmount()
    pausedView.queryClient.clear()
  })

  test("renders amber awaiting_authorization with direct authorize action, blue first_analyzing & analyzing, amber partial_error, and red error", async () => {
    // awaiting_authorization (amber) -> clicking Authorize calls resumePaidCalls
    const authNeeded = makeFreshStatus()
    authNeeded.documents.state = OperationalState.Paused
    authNeeded.documents.reason = "paused"
    authNeeded.documents.counts.waiting = 2
    authNeeded.model.state = OperationalState.Paused
    authNeeded.model.reason = "paused"
    authNeeded.model.pauseKind = PaidCallsPauseKind.AwaitingStart
    authNeeded.model.lastCall = null
    let resumedCalled = false
    mock.setHandler("getStatus", () => Response.json(authNeeded))
    mock.setHandler("resumePaidCalls", () => {
      resumedCalled = true
      return Response.json(EXAMPLES.resumePaidCalls.response)
    })

    const authView = await renderWorkbench("/activity")
    const authBtn = await screen.findByRole("button", { name: "System status: Waiting for authorization" })
    expect(authBtn).toHaveAttribute("data-status-state", "awaiting_authorization")
    expect(authBtn).toHaveAttribute("data-status-tone", "amber")
    await authView.user.click(authBtn)
    await authView.user.click(await screen.findByRole("button", { name: "Authorize & start processing" }))
    await waitFor(() => expect(resumedCalled).toBe(true))
    authView.unmount()
    authView.queryClient.clear()

    // first_analyzing (blue) -> shows compact progress bar and Documents breakdown
    const firstBatch = makeFreshStatus()
    firstBatch.documents.state = OperationalState.Running
    firstBatch.documents.reason = "working"
    firstBatch.documents.counts.running = 1
    firstBatch.documents.counts.waiting = 2
    mock.setHandler("getStatus", () => Response.json(firstBatch))

    const firstView = await renderWorkbench("/activity")
    const firstBtn = await screen.findByRole("button", { name: "System status: Running initial analysis (1)" })
    expect(firstBtn).toHaveAttribute("data-status-state", "first_analyzing")
    expect(firstBtn).toHaveAttribute("data-status-tone", "blue")
    await firstView.user.click(firstBtn)
    expect(await screen.findByRole("progressbar", { name: "Initial batch progress" })).toBeInTheDocument()
    expect(screen.getByText("0 / 3 processed")).toBeInTheDocument()
    expect(screen.getByText("Documents 0/3")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "View batch progress" })).toBeInTheDocument()
    firstView.unmount()
    firstView.queryClient.clear()

    // analyzing (blue) -> shows streaming ongoing progress bar, waiting Beliefs, and channel chips
    const running = makeObservingStatus()
    running.documents.state = OperationalState.Waiting
    running.documents.reason = "queued"
    running.documents.counts.waiting = 1
    running.investigation.state = OperationalState.Running
    running.investigation.reason = "working"
    running.investigation.counts.running = 2
    running.investigation.counts.waitingBeliefs = 4
    mock.setHandler("getStatus", () => Response.json(running))

    const runView = await renderWorkbench("/activity")
    const blueButton = await screen.findByRole("button", { name: "System status: Analyzing (2)" })
    expect(blueButton).toHaveAttribute("data-status-state", "analyzing")
    expect(blueButton).toHaveAttribute("data-status-tone", "blue")
    await runView.user.click(blueButton)
    expect(await screen.findByRole("progressbar", { name: "Ongoing analysis progress" })).toBeInTheDocument()
    expect(screen.getByText("4 Beliefs waiting")).toBeInTheDocument()
    expect(screen.getByText("Documents 1 queued")).toBeInTheDocument()
    expect(screen.getByText("Investigations 2 running")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Runtime status" })).toBeInTheDocument()
    runView.unmount()
    runView.queryClient.clear()

    // partial_error (amber, default fixture example)
    mock.reset()
    installOnboardedSession()
    const warnView = await renderWorkbench("/activity")
    const amberButton = await screen.findByRole("button", { name: "System status: Partially degraded (2)" })
    expect(amberButton).toHaveAttribute("data-status-state", "partial_error")
    expect(amberButton).toHaveAttribute("data-status-tone", "amber")
    await warnView.user.click(amberButton)
    expect(await screen.findByText("Pull requests")).toBeInTheDocument()
    warnView.unmount()
    warnView.queryClient.clear()

    // error (red)
    const failed = makeObservingStatus()
    failed.model.state = OperationalState.Failed
    failed.model.reason = "last_call_failed"
    failed.model.lastCall = { at: "2026-12-20T09:13:10.000Z", succeeded: false, failureCode: "unavailable" }
    mock.setHandler("getStatus", () => Response.json(failed))

    const errView = await renderWorkbench("/activity")
    const redButton = await screen.findByRole("button", { name: "System status: System error (1)" })
    expect(redButton).toHaveAttribute("data-status-state", "error")
    expect(redButton).toHaveAttribute("data-status-tone", "red")
    await errView.user.click(redButton)
    expect(await screen.findByText("Diagnostic summary")).toBeInTheDocument()
    expect(screen.getByText("unavailable")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "View diagnostics" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument()
    errView.unmount()
    errView.queryClient.clear()
  })

  test("shows read-only diagnostic summary without admin link for regular members on error", async () => {
    mock.setHandler("getSession", () =>
      Response.json({
        ...EXAMPLES.getSession.response,
        onboardedAt: "2026-12-01T00:00:00.000Z",
        member: { ...EXAMPLES.getSession.response.member, role: "member" },
        permissions: [Permission.Participate],
      }),
    )
    const failed = makeObservingStatus()
    failed.database.memory = {
      state: OperationalState.Failed,
      reason: "not_prepared",
      action: { code: "restore_memory_database", by: "operator", operation: null },
    }
    mock.setHandler("getStatus", () => Response.json(failed))

    const { user, queryClient } = await renderWorkbench("/activity")
    const redBtn = await screen.findByRole("button", { name: "System status: System error (1)" })
    await user.click(redBtn)
    expect(await screen.findByText("Diagnostic summary")).toBeInTheDocument()
    expect(screen.getByText("Requires a server operator to resolve.")).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "View diagnostics" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument()
    queryClient.clear()
  })

  test("renders Admin Runtime diagnostics panel on /settings/runtime with components, index, allowance, and failed task retry", async () => {
    let retriedDocument = false
    mock.setHandler("retryDocumentVersion", () => {
      retriedDocument = true
      return Response.json(EXAMPLES.retryDocumentVersion.response)
    })

    const { user, queryClient } = await renderWorkbench("/settings/runtime")
    expect(await screen.findByText("Runtime diagnostics")).toBeInTheDocument()
    expect(await screen.findByText("HTTP API")).toBeInTheDocument()
    expect(screen.getByText("memory.hybrid")).toBeInTheDocument()
    expect(screen.getByText("Hourly allowance")).toBeInTheDocument()

    const retryButtons = await screen.findAllByRole("button", { name: "Retry" })
    expect(retryButtons.length).toBeGreaterThan(0)
    await user.click(retryButtons[0]!)
    await waitFor(() => expect(retriedDocument).toBe(true))
    queryClient.clear()
  })

  test("shows high-contrast Inbox unread badge in expanded sidebar with 99+ cap and hides when zero", async () => {
    mock.setHandler("countFindings", () =>
      Response.json({ ...EXAMPLES.countFindings.response, total: 140, open: 125, resolved: 15, unread: 120, priority: 140, priorityUnread: 120 }),
    )

    const { queryClient, unmount } = await renderWorkbench("/knowledge")
    const sidebar = await screen.findByRole("navigation", { name: "Workspace navigation" })
    const inboxBadge = await within(sidebar).findByLabelText("120 unread findings in Inbox")
    expect(inboxBadge).toHaveTextContent("99+")
    unmount()
    queryClient.clear()

    mock.setHandler("countFindings", () =>
      Response.json({ ...EXAMPLES.countFindings.response, total: 5, open: 2, resolved: 3, unread: 0, priority: 5, priorityUnread: 0 }),
    )
    const zeroView = await renderWorkbench("/knowledge")
    const zeroSidebar = await screen.findByRole("navigation", { name: "Workspace navigation" })
    await screen.findByRole("button", { name: /system status/i })
    expect(within(zeroSidebar).queryByLabelText(/unread findings in Inbox/i)).not.toBeInTheDocument()
    zeroView.unmount()
    zeroView.queryClient.clear()
  })

  test("shows collapsed top-bar unread capsule on non-Inbox pages, navigates directly to Inbox without expanding sidebar, and deduplicates on Inbox", async () => {
    useUiStore.setState({ sidebarCollapsed: true })
    mock.setHandler("countFindings", () =>
      Response.json({ ...EXAMPLES.countFindings.response, total: 14, open: 12, resolved: 2, unread: 7, priority: 14, priorityUnread: 7 }),
    )

    const { user, router, queryClient } = await renderWorkbench("/knowledge")

    expect(await screen.findByRole("button", { name: "Expand sidebar ([)" })).toBeInTheDocument()
    const capsule = await screen.findByRole("link", { name: "Open Inbox, 7 unread findings" })
    expect(capsule).toHaveTextContent("7")

    await user.click(capsule)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/inbox")
    })
    expect(useUiStore.getState().sidebarCollapsed).toBe(true)

    await waitFor(() => {
      expect(screen.queryByRole("link", { name: /Open Inbox/i })).not.toBeInTheDocument()
    })
    const inboxHeadingBadge = await screen.findByLabelText("7 unread findings in Inbox")
    expect(inboxHeadingBadge).toHaveTextContent("7")

    queryClient.clear()
  })

  test("shows collapsed unread capsule with 99+ on mobile viewport", async () => {
    window.matchMedia = (query: string) => ({
      matches: query.includes("1000px"),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    })

    mock.setHandler("countFindings", () =>
      Response.json({ ...EXAMPLES.countFindings.response, total: 150, open: 150, resolved: 0, unread: 105, priority: 150, priorityUnread: 105 }),
    )
    const view = await renderWorkbench("/sources/github")
    const capsule = await screen.findByRole("link", { name: "Open Inbox, 105 unread findings" })
    expect(capsule).toHaveTextContent("99+")
    expect(await screen.findByRole("button", { name: /system status/i })).toBeInTheDocument()
    view.unmount()
    view.queryClient.clear()
  })

  test.each([
    "/inbox",
    `/inbox/${EXAMPLES.getTicket.response.finding.id}`,
    "/findings",
    "/knowledge",
    "/activity",
    "/sources/github",
    "/members",
    "/settings/models",
    "/workspace-setup",
    "/account",
  ])("renders the top-right status indicator inside a header on %s", async path => {
    mock.setHandler("getStatus", () => Response.json(makeObservingStatus()))
    const { queryClient, unmount } = await renderWorkbench(path)
    const button = await screen.findByRole("button", { name: "System status: Observing" })
    expect(button.closest("header")).not.toBeNull()
    unmount()
    queryClient.clear()
  })

  test("localizes 9-state labels and collapsed inbox capsule in zh-CN", async () => {
    useUiStore.setState({ locale: "zh-CN", sidebarCollapsed: true })
    mock.setHandler("getPreferences", () => Response.json({ language: "zh-CN", timeZone: "Asia/Shanghai" }))
    mock.setHandler("getStatus", () => Response.json(makeObservingStatus()))
    mock.setHandler("countFindings", () =>
      Response.json({ ...EXAMPLES.countFindings.response, total: 5, open: 5, resolved: 0, unread: 3, priority: 5, priorityUnread: 3 }),
    )

    const { queryClient } = await renderWorkbench("/account")
    expect(await screen.findByRole("button", { name: "系统状态：持续观察中" })).toBeInTheDocument()
    expect(await screen.findByRole("link", { name: "前往提醒页面，3 条未读" })).toHaveTextContent("3")
    queryClient.clear()
  })
})
