import { en, type MessageKey, type Messages } from "./messages/en"
import { zhCN } from "./messages/zh-CN"

export const SUPPORTED_LOCALES = ["en", "zh-CN"] as const
export type Locale = (typeof SUPPORTED_LOCALES)[number]

export const LOCALE_CATALOGS: Record<Locale, Messages> = {
  en,
  "zh-CN": zhCN,
}

export function normalizeLocale(tag: string | null | undefined): Locale | null {
  if (!tag) return null
  const normalized = tag.trim().toLowerCase().replace(/_/g, "-")
  if (!normalized) return null
  if (normalized === "zh" || normalized.startsWith("zh-")) return "zh-CN"
  if (normalized === "en" || normalized.startsWith("en-")) return "en"
  return null
}

export function resolveLocale(preferred?: string | null, browserLanguages?: readonly string[]): Locale {
  const fromPreferred = normalizeLocale(preferred)
  if (fromPreferred) return fromPreferred
  if (browserLanguages) {
    for (const candidate of browserLanguages) {
      const matched = normalizeLocale(candidate)
      if (matched) return matched
    }
  }
  return "en"
}

export function translate(locale: Locale, key: MessageKey, vars?: Record<string, string | number>): string {
  const catalog = LOCALE_CATALOGS[locale] ?? en
  const template = catalog[key] ?? en[key]
  if (!vars) return template
  return template.replace(/\{\{(\w+)\}\}/g, (match: string, name: string) => (name in vars ? String(vars[name]) : match))
}

export type { MessageKey, Messages }
