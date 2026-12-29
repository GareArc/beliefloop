import { ApiErrorCode } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { screen, waitFor } from "@testing-library/react"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { useApiQuery } from "@/api/hooks"
import { AuthGate } from "@/features/auth/auth-gate"
import { apiErrorResponse, type ContractFetchController, DEFAULT_SETUP_STATUS, installContractFetch } from "../helpers/contract-fetch"
import { renderWithProviders } from "../helpers/render"

function ChildThatReadsTopics() {
  useApiQuery("listTopics")
  return <main>Protected child</main>
}

describe("AuthGate", () => {
  let mock: ContractFetchController

  beforeAll(() => {
    mock = installContractFetch()
  })

  afterEach(() => {
    mock.reset()
  })

  afterAll(() => {
    mock.restore()
  })

  test("renders workspace children when installation is initialized and session is active", async () => {
    const { queryClient } = await renderWithProviders(
      <AuthGate>
        <main>Workspace content</main>
      </AuthGate>,
    )

    expect(await screen.findByText("Workspace content")).toBeInTheDocument()
    queryClient.clear()
  })

  test("redirects to /setup preserving signInError when installation is not initialized", async () => {
    window.history.replaceState({}, "", "/inbox?signInError=expired")
    mock.setHandler("getSetupStatus", () =>
      Response.json({
        ...DEFAULT_SETUP_STATUS,
        initialized: false,
      }),
    )

    const { router, queryClient } = await renderWithProviders(
      <AuthGate>
        <main>Workspace content</main>
      </AuthGate>,
      { initialPath: "/inbox" },
    )

    await waitFor(() => {
      expect(router?.state.location.pathname).toBe("/setup")
      expect(router?.state.location.searchStr).toContain("signInError=expired")
    })
    expect(screen.queryByText("Workspace content")).not.toBeInTheDocument()
    queryClient.clear()
  })

  test("shows SignInPage when getSession responds with 401 unauthenticated", async () => {
    mock.setHandler("getSession", () => apiErrorResponse(401, ApiErrorCode.Unauthenticated, "Sign in required"))

    const { queryClient } = await renderWithProviders(
      <AuthGate>
        <main>Workspace content</main>
      </AuthGate>,
    )

    expect(await screen.findByRole("button", { name: /Sign in with Google/i })).toBeInTheDocument()
    expect(screen.queryByText("Workspace content")).not.toBeInTheDocument()
    queryClient.clear()
  })

  test("shows ServiceUnavailableView on 503 unavailable without redirecting to sign-in, and recovers on retry", async () => {
    let unavailable = true
    mock.setHandler("getSession", () =>
      unavailable ? apiErrorResponse(503, ApiErrorCode.Unavailable, "Sign-in is not configured on this server") : Response.json(EXAMPLES.getSession.response),
    )

    const { user, queryClient } = await renderWithProviders(
      <AuthGate>
        <main>Workspace content</main>
      </AuthGate>,
    )

    expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in is not configured on this server")
    expect(screen.queryByRole("button", { name: /Sign in with Google/i })).not.toBeInTheDocument()

    unavailable = false
    await user.click(screen.getByRole("button", { name: /Check again/i }))

    expect(await screen.findByText("Workspace content")).toBeInTheDocument()
    queryClient.clear()
  })

  test("drops cached API queries and shows session-expired sign-in when another operation answers 401", async () => {
    mock.setHandler("listTopics", () => apiErrorResponse(401, ApiErrorCode.Unauthenticated, "Session ended"))

    const { queryClient } = await renderWithProviders(
      <AuthGate>
        <ChildThatReadsTopics />
      </AuthGate>,
    )

    // Session was initially valid, then listTopics returned 401 -> AuthGate must drop cache and show session expired sign-in.
    expect(await screen.findByRole("status")).toHaveTextContent(/session ended/i)
    expect(screen.getByRole("button", { name: /Sign in with Google/i })).toBeInTheDocument()
    expect(queryClient.getQueryCache().findAll({ predicate: ({ queryKey }) => queryKey[2] === "listTopics" })).toHaveLength(0)
    queryClient.clear()
  })
})
