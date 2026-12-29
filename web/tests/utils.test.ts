import { describe, expect, test } from "vitest"
import { cn } from "@/lib/utils"

describe("cn className utility", () => {
  test("merges conditional and conflicting Tailwind utility classes", () => {
    expect(cn("px-2 py-1", null, undefined, { hidden: false, block: true }, "px-4")).toBe("py-1 block px-4")
  })
})
