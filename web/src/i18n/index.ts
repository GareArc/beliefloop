import { useCallback } from "react"
import { type Locale, type MessageKey, resolveLocale, SUPPORTED_LOCALES, translate } from "@/i18n/catalog"
import { useUiStore } from "@/store/ui"

export type { Locale, MessageKey }
export { resolveLocale, SUPPORTED_LOCALES, translate }

export function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return []
  return navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : []
}

export function useI18n() {
  const storedLocale = useUiStore(state => state.locale)
  const setLocale = useUiStore(state => state.setLocale)
  const locale = resolveLocale(storedLocale, browserLanguages())

  const t = useCallback((key: MessageKey, vars?: Record<string, string | number>) => translate(locale, key, vars), [locale])

  return {
    locale,
    storedLocale,
    setLocale,
    t,
  }
}
