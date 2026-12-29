import { ApiErrorCode } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest"
import { FindingComposer } from "@/features/findings/finding-composer"
import { useUiStore } from "@/store/ui"
import { apiErrorResponse, type ContractFetchController, installContractFetch } from "../helpers/contract-fetch"
import { renderWithProviders } from "../helpers/render"

function ControlledComposer({
  canComment = true,
  onOpenResolve = vi.fn(),
  onCommentPosted = vi.fn(),
}: {
  canComment?: boolean
  onOpenResolve?: () => void
  onCommentPosted?: () => void
}) {
  const [draft, setDraft] = useState("")
  const ticket = { ...EXAMPLES.getTicket.response, canComment }
  return <FindingComposer ticket={ticket} draft={draft} onDraftChange={setDraft} onOpenResolve={onOpenResolve} onCommentPosted={onCommentPosted} />
}

describe("FindingComposer", () => {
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

  test("renders nothing when ticket cannot be commented on", async () => {
    const { container, queryClient } = await renderWithProviders(<ControlledComposer canComment={false} />, { withRouter: false })
    expect(container).toBeEmptyDOMElement()
    queryClient.clear()
  })

  test("validates empty input without sending a request", async () => {
    const { user, queryClient } = await renderWithProviders(<ControlledComposer />, { withRouter: false })

    await user.click(screen.getByRole("button", { name: "Comment" }))

    expect(screen.getByRole("alert")).toHaveTextContent("Enter a comment before posting.")
    expect(mock.seen.filter(req => req.method === "POST")).toHaveLength(0)
    queryClient.clear()
  })

  test("only offers active members for mentions, attaches belief references, and clears draft on success", async () => {
    const directory = EXAMPLES.listMembers.response
    const activeMember = { ...directory.members[0]!, id: "active-1", name: "Alice Active", isActive: true }
    const disabledMember = { ...directory.members[0]!, id: "inactive-1", name: "Bob Disabled", isActive: false }
    mock.setHandler("listMembers", () =>
      Response.json({
        ...directory,
        members: [activeMember, disabledMember],
      }),
    )

    let postedBody: unknown = null
    mock.setHandler("addComment", ({ body }) => {
      postedBody = body
      return Response.json(EXAMPLES.addComment.response)
    })

    const onCommentPosted = vi.fn()
    const { user, queryClient } = await renderWithProviders(<ControlledComposer onCommentPosted={onCommentPosted} />, { withRouter: false })

    // Wait for members directory query so mention picker is populated.
    await waitFor(() => expect(mock.seen.some(req => req.url.includes("/api/members"))).toBe(true))

    // Open mention picker and verify inactive member is excluded.
    await user.click(screen.getByRole("button", { name: "Mention teammate" }))
    expect(await screen.findByRole("button", { name: /Alice Active/ })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Bob Disabled/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /Alice Active/ }))

    // Open belief citation picker and attach the first example Belief.
    const firstBelief = EXAMPLES.listBeliefs.response.items[0]!
    await user.click(screen.getByRole("button", { name: "Cite Belief" }))
    await user.click(await screen.findByRole("button", { name: new RegExp(firstBelief.displayId) }))

    await user.type(screen.getByRole("textbox"), "please verify this.")
    await user.click(screen.getByRole("button", { name: "Comment" }))

    await waitFor(() => expect(onCommentPosted).toHaveBeenCalledTimes(1))
    expect(postedBody).toEqual({
      text: expect.stringContaining("@Alice Active"),
      mentions: ["active-1"],
      references: [firstBelief.ref],
    })
    expect(screen.getByRole("textbox")).toHaveValue("")
    expect(useUiStore.getState().toast?.message).toBe("Comment posted")
    queryClient.clear()
  })

  test("shows server error banner when posting comment hits a 409 conflict", async () => {
    mock.setHandler("addComment", () => apiErrorResponse(409, ApiErrorCode.Conflict, "This finding is already resolved."))

    const { user, queryClient } = await renderWithProviders(<ControlledComposer />, { withRouter: false })
    await user.type(screen.getByRole("textbox"), "Attempting late comment")
    await user.click(screen.getByRole("button", { name: "Comment" }))

    expect(await screen.findByText("This finding is already resolved.")).toBeInTheDocument()
    queryClient.clear()
  })
})
