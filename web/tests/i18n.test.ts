import { describe, expect, test } from "vitest"
import { LOCALE_CATALOGS, normalizeLocale, resolveLocale, SUPPORTED_LOCALES, translate } from "@/i18n/catalog"
import { en } from "@/i18n/messages/en"
import { zhCN } from "@/i18n/messages/zh-CN"

describe("web i18n catalog", () => {
  test("every supported locale defines the exact same keys as English", () => {
    const enKeys = Object.keys(en).toSorted()
    expect(Object.keys(zhCN).toSorted()).toEqual(enKeys)
    for (const locale of SUPPORTED_LOCALES) {
      expect(Object.keys(LOCALE_CATALOGS[locale]).toSorted()).toEqual(enKeys)
      for (const key of enKeys) {
        expect(LOCALE_CATALOGS[locale][key as keyof typeof en].trim().length).toBeGreaterThan(0)
      }
    }
  })

  test("normalizes common BCP-47 tags to supported locales", () => {
    expect(normalizeLocale("zh")).toBe("zh-CN")
    expect(normalizeLocale("zh-CN")).toBe("zh-CN")
    expect(normalizeLocale("zh_Hans_CN")).toBe("zh-CN")
    expect(normalizeLocale("zh-TW")).toBe("zh-CN")
    expect(normalizeLocale("en")).toBe("en")
    expect(normalizeLocale("en-US")).toBe("en")
    expect(normalizeLocale("fr-FR")).toBeNull()
    expect(normalizeLocale("")).toBeNull()
    expect(normalizeLocale(null)).toBeNull()
  })

  test("resolves preferred locale over browser languages with English fallback", () => {
    expect(resolveLocale("zh-CN", ["en-US"])).toBe("zh-CN")
    expect(resolveLocale(null, ["fr-FR", "zh-Hans", "en-US"])).toBe("zh-CN")
    expect(resolveLocale(null, ["de-DE", "ja-JP"])).toBe("en")
    expect(resolveLocale(undefined, [])).toBe("en")
  })

  test("interpolates template variables and keeps unknown placeholders intact", () => {
    expect(translate("en", "setup.step2.stagedSummary", { domain: "example.com", email: "alex@example.com" })).toBe("Staged for example.com · alex@example.com")
    expect(translate("zh-CN", "setup.step2.stagedSummary", { domain: "example.com", email: "alex@example.com" })).toBe("已暂存：example.com · alex@example.com")
    expect(translate("en", "setup.step2.expiresHint", {})).toContain("{{time}}")
  })
})
