import { Globe } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dropdown, DropdownRadioGroup, DropdownRadioItem } from "@/components/ui/dropdown-menu"
import { type Locale, SUPPORTED_LOCALES, useI18n } from "@/i18n"
import { cn } from "@/lib/utils"

const LOCALE_KEY = {
  en: "common.language.en",
  "zh-CN": "common.language.zh-CN",
} as const

export function LanguageSwitcher({ className, align = "end" }: { className?: string; align?: "start" | "end" }) {
  const { locale, setLocale, t } = useI18n()

  return (
    <Dropdown
      align={align}
      trigger={
        <Button type="button" variant="ghost" size="sm" aria-label={t("common.language")} className={cn("text-xs", className)}>
          <Globe aria-hidden="true" className="size-3.5 flex-none" />
          <span>{t(LOCALE_KEY[locale])}</span>
        </Button>
      }
    >
      <DropdownRadioGroup value={locale} onValueChange={next => setLocale(next as Locale)}>
        {SUPPORTED_LOCALES.map(code => (
          <DropdownRadioItem key={code} value={code}>
            {t(LOCALE_KEY[code])}
          </DropdownRadioItem>
        ))}
      </DropdownRadioGroup>
    </Dropdown>
  )
}
