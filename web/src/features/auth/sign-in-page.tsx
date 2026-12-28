import { SignInError } from "@beliefloop/contracts/http"
import { Link } from "@tanstack/react-router"
import { AlertCircle, ArrowRight, Moon, Sun } from "lucide-react"
import { signInUrl } from "@/api/client"
import { Brand } from "@/components/domain/brand"
import { LanguageSwitcher } from "@/components/domain/language-switcher"
import { Button } from "@/components/ui/button"
import { cleanReturnToPath, parseSignInError, signInErrorKeys } from "@/features/auth/setup-helpers"
import { useI18n } from "@/i18n"
import { useUiStore } from "@/store/ui"

function handleSignIn(): void {
  const returnTo = typeof window !== "undefined" ? cleanReturnToPath(window.location.href) : "/"
  window.location.href = signInUrl(returnTo)
}

export function SignInPage({ sessionExpired = false }: { sessionExpired?: boolean }) {
  const { t } = useI18n()
  const theme = useUiStore(state => state.theme)
  const toggleTheme = useUiStore(state => state.toggleTheme)
  const errorCode = typeof window !== "undefined" ? parseSignInError(window.location.search) : null
  const errorKeys = errorCode ? signInErrorKeys(errorCode) : null

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <header className="flex flex-none items-center justify-end gap-2 px-6 py-4">
        <LanguageSwitcher />
        <Button type="button" variant="ghost" size="sm" onClick={toggleTheme} className="text-xs">
          {theme === "dark" ? <Sun aria-hidden="true" className="size-3.5" /> : <Moon aria-hidden="true" className="size-3.5" />}
          <span>{t(theme === "dark" ? "common.lightMode" : "common.darkMode")}</span>
        </Button>
      </header>

      <div className="flex flex-1 items-center justify-center px-6 py-12">
        <section className="flex w-full max-w-[420px] flex-col gap-6 rounded-[var(--radius-panel)] border border-hairline bg-card p-8 shadow-[var(--shadow-float)]">
          <div className="flex items-center gap-3">
            <Brand width={36} height={27} surface="var(--card)" />
            <div className="min-w-0">
              <h1 className="text-base font-semibold tracking-[-0.015em] text-foreground">BeliefLoop</h1>
              <p className="text-xs text-muted-foreground">{t("common.workspaceSubtitle")}</p>
            </div>
          </div>

          <div className="space-y-1.5">
            <h2 className="text-lg font-semibold tracking-[-0.02em] text-foreground">{t("signIn.title")}</h2>
            <p className="text-sm leading-relaxed text-secondary-text">{t("signIn.description")}</p>
          </div>

          {sessionExpired && !errorKeys && (
            <div role="status" className="flex items-start gap-2.5 rounded-[8px] border border-hairline bg-inset px-3.5 py-2.5 text-xs text-secondary-text">
              <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
              <p>{t("signIn.sessionExpired")}</p>
            </div>
          )}

          {errorKeys && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-[8px] border border-[color-mix(in_srgb,var(--destructive)_32%,transparent)] bg-[color-mix(in_srgb,var(--red-bg)_55%,var(--background))] px-3.5 py-3 text-xs text-destructive"
            >
              <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none" />
              <div className="space-y-0.5">
                <p className="font-semibold">{t(errorKeys.title)}</p>
                <p className="leading-relaxed text-secondary-text">{t(errorKeys.detail)}</p>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-3">
            {errorCode === SignInError.SetupRequired ? (
              <Button asChild className="min-h-10 w-full text-sm">
                <Link to="/setup">
                  <span>{t("signIn.goToSetup")}</span>
                  <ArrowRight aria-hidden="true" className="size-4" />
                </Link>
              </Button>
            ) : (
              <Button onClick={handleSignIn} className="min-h-10 w-full text-sm">
                <span>{t("signIn.button")}</span>
                <ArrowRight aria-hidden="true" className="size-4" />
              </Button>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
