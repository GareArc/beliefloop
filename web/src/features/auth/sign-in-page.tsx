import { SIGN_IN_ERROR_PARAM, SignInError } from "@contracts/http"
import { AlertCircle, ArrowRight, Moon, Sun } from "lucide-react"
import { signInUrl } from "@/api/client"
import { Brand } from "@/components/domain/brand"
import { Button } from "@/components/ui/button"
import { useUiStore } from "@/store/ui"

const SIGN_IN_ERROR_MESSAGES: Record<SignInError, { title: string; detail: string }> = {
  [SignInError.Cancelled]: {
    title: "Sign-in was cancelled",
    detail: "You cancelled Google sign-in before completing authentication. Try again when ready.",
  },
  [SignInError.Expired]: {
    title: "Sign-in attempt expired",
    detail: "The authentication flow timed out or belongs to another browser tab. Start a fresh sign-in.",
  },
  [SignInError.DomainNotAllowed]: {
    title: "Google Workspace domain not allowed",
    detail: "This BeliefLoop workspace only accepts accounts from an authorized Google Workspace domain.",
  },
  [SignInError.EmailNotVerified]: {
    title: "Email address not verified",
    detail: "Your Google account must have a verified email address before signing in.",
  },
  [SignInError.AccountDisabled]: {
    title: "Account disabled",
    detail: "An administrator has disabled your account. Contact a workspace Admin if you need access restored.",
  },
  [SignInError.WrongAccount]: {
    title: "Wrong Google account",
    detail: "This sign-in step requires a different Google account than the one you selected. Try again with the expected account.",
  },
  [SignInError.SettingsChanged]: {
    title: "Sign-in settings changed",
    detail: "Workspace sign-in settings were updated while sign-in was in progress. Start a fresh sign-in.",
  },
  [SignInError.SetupRequired]: {
    title: "Initial setup required",
    detail: "Nobody can sign in until an administrator completes the initial workspace setup.",
  },
  [SignInError.Failed]: {
    title: "Sign-in failed",
    detail: "Google sign-in could not be completed. Please try again or contact your server operator.",
  },
}

function readSignInError(): SignInError | null {
  if (typeof window === "undefined") return null
  const raw = new URLSearchParams(window.location.search).get(SIGN_IN_ERROR_PARAM)
  if (!raw) return null
  const values = Object.values(SignInError) as string[]
  return values.includes(raw) ? (raw as SignInError) : SignInError.Failed
}

function cleanReturnTo(): string {
  if (typeof window === "undefined") return "/"
  const url = new URL(window.location.href)
  url.searchParams.delete(SIGN_IN_ERROR_PARAM)
  const search = url.searchParams.toString()
  return `${url.pathname}${search ? `?${search}` : ""}`
}

function handleSignIn(): void {
  window.location.href = signInUrl(cleanReturnTo())
}

export function SignInPage({ sessionExpired = false }: { sessionExpired?: boolean }) {
  const theme = useUiStore(state => state.theme)
  const toggleTheme = useUiStore(state => state.toggleTheme)
  const errorCode = readSignInError()
  const errorInfo = errorCode ? SIGN_IN_ERROR_MESSAGES[errorCode] : null

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex flex-1 items-center justify-center px-6 py-12">
        <section className="flex w-full max-w-[420px] flex-col gap-6 rounded-[var(--radius-panel)] border border-hairline bg-card p-8 shadow-[var(--shadow-float)]">
          <div className="flex items-center gap-3">
            <Brand width={36} height={27} surface="var(--card)" />
            <div className="min-w-0">
              <h1 className="text-base font-semibold tracking-[-0.015em] text-foreground">BeliefLoop</h1>
              <p className="text-xs text-muted-foreground">Cognitive Workbench</p>
            </div>
          </div>

          <div className="space-y-1.5">
            <h2 className="text-lg font-semibold tracking-[-0.02em] text-foreground">Sign in to continue</h2>
            <p className="text-sm leading-relaxed text-secondary-text">
              Turn authorized code changes and team documents into traceable Beliefs, review evidence-backed gaps, and record shared resolutions.
            </p>
          </div>

          {sessionExpired && !errorInfo && (
            <div role="status" className="flex items-start gap-2.5 rounded-[8px] border border-hairline bg-inset px-3.5 py-2.5 text-xs text-secondary-text">
              <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
              <p>Your session ended or is no longer active. Sign in again to continue.</p>
            </div>
          )}

          {errorInfo && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-[8px] border border-[color-mix(in_srgb,var(--destructive)_32%,transparent)] bg-[color-mix(in_srgb,var(--red-bg)_55%,var(--background))] px-3.5 py-3 text-xs text-destructive"
            >
              <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none" />
              <div className="space-y-0.5">
                <p className="font-semibold">{errorInfo.title}</p>
                <p className="leading-relaxed text-secondary-text">{errorInfo.detail}</p>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-3">
            <Button onClick={handleSignIn} className="min-h-10 w-full text-sm">
              <span>Sign in with Google</span>
              <ArrowRight aria-hidden="true" className="size-4" />
            </Button>
            <p className="text-center text-xs text-muted-foreground">Sessions are stored in an HTTP-only cookie on this origin.</p>
          </div>
        </section>
      </div>

      <footer className="flex flex-none items-center justify-end px-6 py-4">
        <button
          type="button"
          onClick={toggleTheme}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--radius)] px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
        >
          {theme === "dark" ? <Sun aria-hidden="true" className="size-3.5" /> : <Moon aria-hidden="true" className="size-3.5" />}
          <span>{theme === "dark" ? "Light appearance" : "Dark appearance"}</span>
        </button>
      </footer>
    </div>
  )
}
