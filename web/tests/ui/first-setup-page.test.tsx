import { EXCHANGE_EXAMPLES, NAMED_EXAMPLES } from "@beliefloop/contracts/http/examples"
import { QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { createAppRouter } from "@/router"
import { type ContractFetchController, DEFAULT_SETUP_STATUS, installContractFetch } from "../helpers/contract-fetch"
import { createTestQueryClient } from "../helpers/render"

async function renderSetupRoute() {
  const queryClient = createTestQueryClient()
  const router = createAppRouter(createMemoryHistory({ initialEntries: ["/setup"] }))
  await router.load()

  const user = userEvent.setup()
  // Mount with the exact provider tree used by `src/main.tsx` (no extra test-only TooltipProvider).
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { queryClient, user }
}

describe("FirstSetupPage (real app router)", () => {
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

  test("saves Google sign-in config and renders accepted connection test card without crashing", async () => {
    mock.setHandler("getSetupStatus", () =>
      Response.json({
        ...DEFAULT_SETUP_STATUS,
        initialized: false,
        codeRedeemed: true,
      }),
    )
    mock.setHandler("getSetupSignIn", () =>
      Response.json({
        ...EXCHANGE_EXAMPLES.redeemSetupCode.response,
        signIn: null,
      }),
    )
    mock.setHandler("saveSetupSignIn", () => Response.json(EXCHANGE_EXAMPLES.saveSetupSignIn.response))
    mock.setHandler("testSetupSignIn", () => Response.json(EXCHANGE_EXAMPLES.testSetupSignIn.response))

    const { queryClient, user } = await renderSetupRoute()

    await user.type(await screen.findByLabelText(/Google Client ID/i), "123456789012-present.apps.googleusercontent.com")
    await user.type(screen.getByLabelText(/Google Client Secret/i), "invented-client-secret")
    await user.type(screen.getByLabelText(/Allowed domain/i), "example.com")
    await user.type(screen.getByLabelText(/First Admin email/i), "alex@example.com")

    await user.click(screen.getByRole("button", { name: /Save & test/i }))

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/Google accepted the client/i)
    })
    expect(screen.getByRole("button", { name: /Sign in with Google to finish setup/i })).toBeEnabled()
    queryClient.clear()
  })

  test("renders refused connection test card and keeps Google sign-in disabled", async () => {
    mock.setHandler("getSetupStatus", () =>
      Response.json({
        ...DEFAULT_SETUP_STATUS,
        initialized: false,
        codeRedeemed: true,
      }),
    )
    mock.setHandler("getSetupSignIn", () =>
      Response.json({
        ...EXCHANGE_EXAMPLES.redeemSetupCode.response,
        signIn: null,
      }),
    )
    mock.setHandler("saveSetupSignIn", () => Response.json(EXCHANGE_EXAMPLES.saveSetupSignIn.response))
    mock.setHandler("testSetupSignIn", () => Response.json(NAMED_EXAMPLES.testSignInSettings!.responses!.refused!.value))

    const { queryClient, user } = await renderSetupRoute()

    await user.type(await screen.findByLabelText(/Google Client ID/i), "123456789012-present.apps.googleusercontent.com")
    await user.type(screen.getByLabelText(/Google Client Secret/i), "wrong-secret")
    await user.type(screen.getByLabelText(/Allowed domain/i), "example.com")
    await user.type(screen.getByLabelText(/First Admin email/i), "alex@example.com")

    await user.click(screen.getByRole("button", { name: /Save & test/i }))

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/Google refused the client ID or secret/i)
    })
    expect(screen.getByRole("button", { name: /Sign in with Google to finish setup/i })).toBeDisabled()
    queryClient.clear()
  })
})
