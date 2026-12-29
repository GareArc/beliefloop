import { ApiErrorCode, SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { act, waitFor } from "@testing-library/react"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { useApiMutation, useApiQuery, usePagedApiQuery, useViewer } from "@/api/hooks"
import { useViewerStore } from "@/api/viewer"
import { apiErrorResponse, type ContractFetchController, installContractFetch } from "../helpers/contract-fetch"
import { createTestQueryClient, renderHookWithProviders } from "../helpers/render"

describe("API React hooks", () => {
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

  test("useApiQuery isolates cache by simulated member and prevents cross-member placeholder leakage", async () => {
    const queryClient = createTestQueryClient()
    const baseSession = EXAMPLES.getSession.response
    mock.setHandler("getSession", ({ request }) => {
      const header = request.headers.get(SIMULATED_MEMBER_HEADER)
      if (header === "robin") {
        return Response.json({
          ...baseSession,
          member: { ...baseSession.member, id: "robin", name: "Robin" },
        })
      }
      return Response.json(baseSession)
    })

    const { result } = renderHookWithProviders(() => useApiQuery("getSession", undefined, { keepPrevious: true }), { queryClient })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data?.member.id).toBe(baseSession.member.id)

    let releaseRobin!: () => void
    const pendingRobin = new Promise<void>(resolve => {
      releaseRobin = resolve
    })
    mock.setHandler("getSession", async () => {
      await pendingRobin
      return Response.json({
        ...baseSession,
        member: { ...baseSession.member, id: "robin", name: "Robin" },
      })
    })

    act(() => {
      useViewerStore.getState().select("robin")
    })

    // While Robin's session is still loading, keepPrevious must NOT show the previous member's session.
    await waitFor(() => expect(result.current.isLoading).toBe(true))
    expect(result.current.data).toBeUndefined()

    releaseRobin()
    await waitFor(() => expect(result.current.data?.member.id).toBe("robin"))
    expect(mock.seen.at(-1)?.headers.get(SIMULATED_MEMBER_HEADER)).toBe("robin")
    queryClient.clear()
  })

  test("usePagedApiQuery loads subsequent pages and deduplicates shifted items", async () => {
    const queryClient = createTestQueryClient()
    const base = EXAMPLES.listFindings.response
    const itemA = { ...base.items[0]!, id: "finding-a", question: "Question A" }
    const itemB = { ...base.items[0]!, id: "finding-b", question: "Question B" }
    const itemC = { ...base.items[0]!, id: "finding-c", question: "Question C" }

    mock.setHandler("listFindings", ({ query }) => {
      const offset = Number(query.offset ?? 0)
      if (offset === 0) {
        return Response.json({ ...base, items: [itemA, itemB], total: 3, offset: 0 })
      }
      // Simulate itemB shifting into page 2: uniqueBy must keep only the first occurrence.
      return Response.json({ ...base, items: [itemB, itemC], total: 3, offset: 2 })
    })

    const { result } = renderHookWithProviders(() => usePagedApiQuery("listFindings", { query: { limit: 2 } }), { queryClient })
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    expect(result.current.hasNextPage).toBe(true)

    await act(async () => {
      await result.current.fetchNextPage()
    })

    await waitFor(() => expect(result.current.items).toHaveLength(3))
    expect(result.current.items?.map(item => item.id)).toEqual(["finding-a", "finding-b", "finding-c"])
    expect(result.current.hasNextPage).toBe(false)
    queryClient.clear()
  })

  test("useApiMutation refetches non-FIXED queries on success and 409 conflict, but skips FIXED and previewDocument", async () => {
    const queryClient = createTestQueryClient()
    let ticketCalls = 0
    let capabilityCalls = 0

    mock.setHandler("getTicket", () => {
      ticketCalls += 1
      return Response.json(EXAMPLES.getTicket.response)
    })
    mock.setHandler("getIntakeCapabilities", () => {
      capabilityCalls += 1
      return Response.json(EXAMPLES.getIntakeCapabilities.response)
    })

    const { result } = renderHookWithProviders(
      () => ({
        ticket: useApiQuery("getTicket", { params: { ticketId: "ticket-1" } }),
        capabilities: useApiQuery("getIntakeCapabilities"),
        addComment: useApiMutation("addComment"),
        preview: useApiMutation("previewDocument"),
      }),
      { queryClient },
    )

    await waitFor(() => expect(result.current.ticket.isSuccess && result.current.capabilities.isSuccess).toBe(true))
    expect(ticketCalls).toBe(1)
    expect(capabilityCalls).toBe(1)

    // previewDocument is read-only preview: must NOT invalidate active queries.
    await act(async () => {
      await result.current.preview.mutateAsync({ body: EXAMPLES.previewDocument.body! })
    })
    expect(ticketCalls).toBe(1)
    expect(capabilityCalls).toBe(1)

    // Regular write: refetches getTicket, keeps FIXED getIntakeCapabilities untouched.
    await act(async () => {
      await result.current.addComment.mutateAsync({
        params: { ticketId: "ticket-1" },
        body: { text: "Looks good", mentions: [], references: [] },
      })
    })
    expect(ticketCalls).toBe(2)
    expect(capabilityCalls).toBe(1)

    // 409 Conflict must also invalidate queries so the screen refreshes stale state.
    mock.setHandler("addComment", () => apiErrorResponse(409, ApiErrorCode.Conflict, "Ticket already resolved"))
    await act(async () => {
      await result.current.addComment
        .mutateAsync({
          params: { ticketId: "ticket-1" },
          body: { text: "Late comment", mentions: [], references: [] },
        })
        .catch(() => undefined)
    })
    await waitFor(() => expect(ticketCalls).toBe(3))
    expect(capabilityCalls).toBe(1)
    queryClient.clear()
  })

  test("useViewer resolves historical member names, detects 401 sign-out, and clears unknown simulated memberId", async () => {
    const queryClient = createTestQueryClient()
    const directory = EXAMPLES.listMembers.response
    const firstMember = directory.members[0]!
    const historicalMember = directory.historical[0]

    const { result } = renderHookWithProviders(() => useViewer(), { queryClient })
    await waitFor(() => expect(result.current.member).toBeDefined())
    expect(result.current.isSignedOut).toBe(false)
    expect(result.current.nameOf(firstMember.id)).toBe(firstMember.name)
    if (historicalMember) {
      expect(result.current.nameOf(historicalMember.id)).toBe(historicalMember.name)
    }
    expect(result.current.nameOf("unknown-id")).toBe("unknown-id")

    // Selecting an unknown simulated member that returns 400 invalid_input should reset memberId to null.
    mock.setHandler("getSession", ({ request }) => {
      if (request.headers.get(SIMULATED_MEMBER_HEADER) === "ghost") {
        return apiErrorResponse(400, ApiErrorCode.InvalidInput, "Unknown simulated member")
      }
      return Response.json(EXAMPLES.getSession.response)
    })

    act(() => {
      result.current.select("ghost")
    })
    await waitFor(() => expect(useViewerStore.getState().memberId).toBeNull())

    // 401 unauthenticated sets isSignedOut to true.
    mock.setHandler("getSession", () => apiErrorResponse(401, ApiErrorCode.Unauthenticated, "Sign in required"))
    await act(async () => {
      await queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[2] === "getSession" })
    })
    await waitFor(() => expect(result.current.isSignedOut).toBe(true))
    queryClient.clear()
  })
})
