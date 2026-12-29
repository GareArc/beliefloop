import { act, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { base64Of } from "@/api/document-file"
import { useI18n } from "@/i18n"
import { copyToClipboard } from "@/lib/clipboard"

describe("browser-dependent utilities and useI18n hook", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test("base64Of encodes exact UTF-8 blob bytes as base64", async () => {
    const blob = new Blob(["Hello 世界"], { type: "text/plain;charset=utf-8" })
    const encoded = await base64Of(blob)
    expect(Buffer.from(encoded, "base64").toString("utf8")).toBe("Hello 世界")
  })

  test("copyToClipboard uses navigator.clipboard when available and falls back to execCommand on failure", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    })

    expect(await copyToClipboard("B-001")).toBe(true)
    expect(writeText).toHaveBeenCalledWith("B-001")

    writeText.mockRejectedValueOnce(new Error("permission denied"))
    const execCommand = vi.fn().mockReturnValue(true)
    Object.defineProperty(document, "execCommand", {
      value: execCommand,
      configurable: true,
    })

    expect(await copyToClipboard("B-002")).toBe(true)
    expect(execCommand).toHaveBeenCalledWith("copy")
    // Ensure fallback textarea is removed from DOM.
    expect(document.querySelector("textarea")).toBeNull()
  })

  test("useI18n resolves locale from store override and updates document lang", () => {
    const { result } = renderHook(() => useI18n())
    expect(result.current.locale).toBe("en")

    act(() => {
      result.current.setLocale("zh-CN")
    })
    expect(result.current.locale).toBe("zh-CN")
    expect(document.documentElement.lang).toBe("zh-CN")
    expect(result.current.t("common.retry")).not.toBe("Check again")
  })
})
