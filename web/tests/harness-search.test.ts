import { SignInError } from "@beliefloop/contracts/http"
import { describe, expect, test } from "vitest"
import { HarnessSearch, VIEWS } from "@/harness/search"

describe("HarnessSearch schema", () => {
  test("defaults missing or invalid views to inbox and strips malformed optional fields", () => {
    expect(HarnessSearch.parse({})).toEqual({ view: "inbox" })
    expect(HarnessSearch.parse({ view: "nonexistent", number: "not-a-number", signInError: "bogus" })).toEqual({
      view: "inbox",
      number: undefined,
      signInError: undefined,
    })
  })

  test("preserves every valid view and typed query parameter", () => {
    for (const view of VIEWS) {
      expect(HarnessSearch.parse({ view }).view).toBe(view)
    }
    expect(
      HarnessSearch.parse({
        view: "document",
        id: "docs/policy.md",
        locator: "L10-L20",
        number: 3,
        signInError: SignInError.Expired,
      }),
    ).toEqual({
      view: "document",
      id: "docs/policy.md",
      locator: "L10-L20",
      number: 3,
      signInError: SignInError.Expired,
    })
  })
})
