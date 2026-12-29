import { ApiErrorCode, ConnectionOutcome, type ConnectionTest, type SetupProgress, SetupPurpose } from "@beliefloop/contracts/http"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { AlertCircle, AlertTriangle, ArrowLeft, ArrowRight, Check, Copy, Loader2, Moon, RefreshCw, Sun } from "lucide-react"
import { type FormEvent, useState } from "react"
import { authSetup, hasCode, startSetupSignInUrl } from "@/api/client"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Brand } from "@/components/domain/brand"
import { ConnectionTestCard } from "@/components/domain/connection-test-card"
import { LanguageSwitcher } from "@/components/domain/language-switcher"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { deriveSetupStage, parseSignInError, signInErrorKeys } from "@/features/auth/setup-helpers"
import { useI18n } from "@/i18n"
import { copyToClipboard } from "@/lib/clipboard"
import { useUiStore } from "@/store/ui"

export const AUTH_SETUP_STATUS_KEY = ["auth-setup-status"] as const
const AUTH_SETUP_SIGN_IN_KEY = ["auth-setup-sign-in"] as const

export function FirstSetupPage() {
  const queryClient = useQueryClient()
  const { locale, t } = useI18n()
  const theme = useUiStore(state => state.theme)
  const toggleTheme = useUiStore(state => state.toggleTheme)

  const [codeInput, setCodeInput] = useState("")
  const [copiedCallback, setCopiedCallback] = useState(false)

  // Staged Google OAuth form state (secret is strictly transient local state, never persisted or cached).
  const [draftClientId, setDraftClientId] = useState<string | null>(null)
  const [clientSecret, setClientSecret] = useState("")
  const [draftAllowedDomain, setDraftAllowedDomain] = useState<string | null>(null)
  const [draftAdminEmail, setDraftAdminEmail] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<ConnectionTest | null>(null)

  const signInErrorCode = typeof window !== "undefined" ? parseSignInError(window.location.search) : null
  const signInError = signInErrorCode ? signInErrorKeys(signInErrorCode) : null

  const statusQuery = useQuery({
    queryKey: AUTH_SETUP_STATUS_KEY,
    queryFn: ({ signal }) => authSetup.getStatus({ signal }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  })

  const status = statusQuery.data
  const stage = status ? deriveSetupStage(status) : null

  const progressQuery = useQuery({
    queryKey: AUTH_SETUP_SIGN_IN_KEY,
    queryFn: ({ signal }) => authSetup.getSignIn({ signal }),
    enabled: stage === "configure",
    staleTime: 0,
    retry: false,
  })

  const progress: SetupProgress | undefined = progressQuery.data
  const staged = progress?.signIn ?? null
  const clientId = draftClientId ?? staged?.clientId ?? ""
  const allowedDomain = draftAllowedDomain ?? staged?.allowedDomain ?? ""
  const adminEmail = draftAdminEmail ?? staged?.adminEmail ?? ""

  const redeemMutation = useMutation({
    mutationFn: (code: string) => authSetup.redeemCode({ code }),
    onSuccess: data => {
      setCodeInput("")
      queryClient.setQueryData(AUTH_SETUP_SIGN_IN_KEY, data)
      void queryClient.invalidateQueries({ queryKey: AUTH_SETUP_STATUS_KEY })
    },
  })

  const saveAndTestMutation = useMutation({
    mutationFn: async () => {
      const trimmedClientId = clientId.trim()
      const trimmedSecret = clientSecret.trim()
      const trimmedDomain = allowedDomain.trim().toLowerCase()
      const trimmedEmail = adminEmail.trim().toLowerCase()

      const saved = await authSetup.saveSignIn({
        clientId: trimmedClientId,
        ...(trimmedSecret ? { clientSecret: { action: "replace" as const, value: trimmedSecret } } : {}),
        allowedDomain: trimmedDomain,
        adminEmail: trimmedEmail,
      })
      const tested = await authSetup.testSignIn()
      return { saved, tested }
    },
    onSuccess: ({ saved, tested }) => {
      setClientSecret("")
      setDraftClientId(null)
      setDraftAllowedDomain(null)
      setDraftAdminEmail(null)
      setTestResult(tested)
      queryClient.setQueryData(AUTH_SETUP_SIGN_IN_KEY, saved)
    },
  })

  const handleRedeem = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = codeInput.trim()
    if (!trimmed) return
    redeemMutation.mutate(trimmed)
  }

  const handleSaveAndTest = (event: FormEvent) => {
    event.preventDefault()
    saveAndTestMutation.mutate()
  }

  const handleCopyCallback = async () => {
    if (!status?.callbackUrl) return
    const ok = await copyToClipboard(status.callbackUrl)
    if (ok) {
      setCopiedCallback(true)
      window.setTimeout(() => setCopiedCallback(false), 1800)
    }
  }

  const handleStartGoogleSignIn = () => {
    const returnTo = progress?.purpose === SetupPurpose.Recovery ? "/" : "/workspace-setup"
    window.location.href = startSetupSignInUrl(returnTo)
  }

  const isRecovery = progress ? progress.purpose === SetupPurpose.Recovery : Boolean(status?.initialized)
  const isSameStagedClient = Boolean(staged && staged.clientId === clientId.trim())
  const hasUnsavedChanges =
    !staged ||
    staged.clientId !== clientId.trim() ||
    staged.allowedDomain !== allowedDomain.trim().toLowerCase() ||
    staged.adminEmail !== adminEmail.trim().toLowerCase() ||
    clientSecret.trim().length > 0
  const canSubmitSignInForm =
    clientId.trim().length > 0 && allowedDomain.trim().length > 0 && adminEmail.trim().length > 0 && (clientSecret.trim().length > 0 || isSameStagedClient)
  const canLaunchGoogle = Boolean(staged) && !hasUnsavedChanges && !saveAndTestMutation.isPending && testResult?.outcome !== ConnectionOutcome.Refused

  const expiresDisplay = progress
    ? new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" }).format(new Date(progress.expiresAt))
    : null

  const claimExpiredError = hasCode(progressQuery.error, ApiErrorCode.Unauthenticated)

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="flex flex-none items-center justify-between gap-4 px-6 py-4">
        <div className="flex items-center gap-2.5">
          <Brand width={30} height={22} surface="var(--background)" />
          <span className="text-sm font-semibold tracking-[-0.015em] text-foreground">BeliefLoop</span>
          {status && <span className="text-xs text-muted-foreground">· {t(isRecovery ? "setup.badge.recovery" : "setup.badge.bootstrap")}</span>}
        </div>

        <div className="flex items-center gap-2">
          {status?.initialized && (
            <Button variant="ghost" size="sm" asChild>
              <Link to="/">
                <ArrowLeft aria-hidden="true" className="size-3.5" />
                <span>{t("setup.backToSignIn")}</span>
              </Link>
            </Button>
          )}
          <LanguageSwitcher />
          <Button type="button" variant="ghost" size="sm" onClick={toggleTheme} className="text-xs">
            {theme === "dark" ? <Sun aria-hidden="true" className="size-3.5" /> : <Moon aria-hidden="true" className="size-3.5" />}
            <span className="hidden sm:inline">{t(theme === "dark" ? "common.lightMode" : "common.darkMode")}</span>
          </Button>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-6 py-8">
        <section className="flex w-full max-w-[520px] flex-col gap-5 rounded-[var(--radius-panel)] border border-hairline bg-card p-7 shadow-[var(--shadow-float)]">
          <div className="space-y-1">
            <h1 className="text-lg font-semibold tracking-[-0.02em] text-foreground">{t(isRecovery ? "setup.title.recovery" : "setup.title.bootstrap")}</h1>
            <p className="text-xs leading-relaxed text-secondary-text">{t(isRecovery ? "setup.subtitle.recovery" : "setup.subtitle.bootstrap")}</p>
          </div>

          {signInError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-[8px] bg-[color-mix(in_srgb,var(--red-bg)_55%,var(--background))] px-3.5 py-2.5 text-xs text-destructive"
            >
              <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none" />
              <div className="space-y-0.5">
                <p className="font-semibold">{t(signInError.title)}</p>
                <p className="leading-relaxed text-secondary-text">
                  {t(signInError.detail)} {t("setup.step2.signInErrorNote")}
                </p>
              </div>
            </div>
          )}

          {statusQuery.isLoading && !status && (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              <span>{t("common.loading")}</span>
            </div>
          )}

          <ApiErrorBanner error={statusQuery.error} onRetry={() => void statusQuery.refetch()} />

          {/* Stage 0: Operator problems */}
          {status && stage === "problems" && (
            <div role="alert" className="flex flex-col gap-3 rounded-[8px] bg-difference-soft/45 p-3.5">
              <div className="flex items-center gap-2 text-warning">
                <AlertTriangle aria-hidden="true" className="size-4 flex-none" />
                <h2 className="text-sm font-semibold text-foreground">{t("setup.problems.title")}</h2>
              </div>
              <p className="text-xs text-secondary-text">{t("setup.problems.description")}</p>
              <ul className="list-disc space-y-1 pl-5 text-xs text-foreground">
                {status.problems.map(problem => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
              <div className="flex justify-end pt-1">
                <Button variant="outline" size="sm" onClick={() => void statusQuery.refetch()}>
                  <RefreshCw aria-hidden="true" className="size-3.5" />
                  <span>{t("common.retry")}</span>
                </Button>
              </div>
            </div>
          )}

          {/* Soft borderless redirect URI surface */}
          {status && stage !== "problems" && (
            <div className="flex flex-col gap-1 rounded-[8px] bg-inset/75 px-3.5 py-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-secondary-text">{t("setup.callback.label")}</span>
                {status.callbackUrl && (
                  <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void handleCopyCallback()}>
                    {copiedCallback ? <Check aria-hidden="true" className="size-3 text-green" /> : <Copy aria-hidden="true" className="size-3" />}
                    <span>{t(copiedCallback ? "common.copied" : "common.copy")}</span>
                  </Button>
                )}
              </div>
              {status.callbackUrl ? (
                <code className="break-all font-mono text-[11px] text-foreground">{status.callbackUrl}</code>
              ) : (
                <p className="text-warning">{t("setup.callback.missing")}</p>
              )}
            </div>
          )}

          {/* Stage 1: Redeem setup code */}
          {status && (stage === "redeem" || claimExpiredError) && (
            <form onSubmit={handleRedeem} className="flex flex-col gap-4">
              <div className="space-y-0.5">
                <h2 className="text-sm font-semibold text-foreground">{t("setup.step1.title")}</h2>
                <p className="text-xs text-muted-foreground">{t("setup.step1.description")}</p>
              </div>

              <Field label={t("setup.step1.codeLabel")} htmlFor="setup-code-input">
                <Input
                  id="setup-code-input"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("setup.step1.codePlaceholder")}
                  value={codeInput}
                  onChange={event => setCodeInput(event.target.value)}
                  disabled={redeemMutation.isPending}
                />
              </Field>

              <ApiErrorBanner error={redeemMutation.error} />

              <div className="flex justify-end">
                <Button type="submit" disabled={!codeInput.trim() || redeemMutation.isPending}>
                  {redeemMutation.isPending ? (
                    <>
                      <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                      <span>{t("setup.step1.verifying")}</span>
                    </>
                  ) : (
                    <>
                      <span>{t("setup.step1.submit")}</span>
                      <ArrowRight aria-hidden="true" className="size-4" />
                    </>
                  )}
                </Button>
              </div>
            </form>
          )}

          {/* Stage 2 & 3 inside the same panel — single divider only above final Google sign-in button */}
          {status && stage === "configure" && !claimExpiredError && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold text-foreground">{t("setup.step2.title")}</h2>
                {expiresDisplay && <span className="text-[11px] text-muted-foreground">{t("setup.step2.expiresHint", { time: expiresDisplay })}</span>}
              </div>

              {progressQuery.isLoading && !progress && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                  <span>{t("common.loading")}</span>
                </div>
              )}

              <ApiErrorBanner error={progressQuery.error} onRetry={() => void progressQuery.refetch()} />

              <form onSubmit={handleSaveAndTest} className="flex flex-col gap-3.5">
                <Field label={t("setup.step2.clientIdLabel")} htmlFor="setup-client-id">
                  <Input
                    id="setup-client-id"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t("setup.step2.clientIdPlaceholder")}
                    value={clientId}
                    onChange={event => {
                      setDraftClientId(event.target.value)
                      setTestResult(null)
                    }}
                    disabled={saveAndTestMutation.isPending}
                  />
                </Field>

                <Field
                  label={t("setup.step2.clientSecretLabel")}
                  htmlFor="setup-client-secret"
                  hint={isSameStagedClient ? t("setup.step2.clientSecretKeepHint") : undefined}
                >
                  <Input
                    id="setup-client-secret"
                    type="password"
                    autoComplete="new-password"
                    placeholder={t("setup.step2.clientSecretPlaceholder")}
                    value={clientSecret}
                    onChange={event => {
                      setClientSecret(event.target.value)
                      setTestResult(null)
                    }}
                    disabled={saveAndTestMutation.isPending}
                  />
                </Field>

                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <Field label={t("setup.step2.allowedDomainLabel")} htmlFor="setup-allowed-domain">
                    <Input
                      id="setup-allowed-domain"
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t("setup.step2.allowedDomainPlaceholder")}
                      value={allowedDomain}
                      onChange={event => {
                        setDraftAllowedDomain(event.target.value)
                        setTestResult(null)
                      }}
                      disabled={saveAndTestMutation.isPending}
                    />
                  </Field>

                  <Field label={t("setup.step2.adminEmailLabel")} htmlFor="setup-admin-email">
                    <Input
                      id="setup-admin-email"
                      type="email"
                      autoComplete="email"
                      placeholder={t("setup.step2.adminEmailPlaceholder")}
                      value={adminEmail}
                      onChange={event => {
                        setDraftAdminEmail(event.target.value)
                        setTestResult(null)
                      }}
                      disabled={saveAndTestMutation.isPending}
                    />
                  </Field>
                </div>

                <ApiErrorBanner error={saveAndTestMutation.error} />

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {staged && !hasUnsavedChanges ? (
                    <span className="text-xs text-muted-foreground">
                      {t("setup.step2.stagedSummary", { domain: staged.allowedDomain, email: staged.adminEmail })}
                    </span>
                  ) : (
                    <span />
                  )}

                  <Button type="submit" variant="outline" size="sm" disabled={!canSubmitSignInForm || saveAndTestMutation.isPending}>
                    {saveAndTestMutation.isPending ? (
                      <>
                        <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                        <span>{t("setup.step2.testing")}</span>
                      </>
                    ) : (
                      <span>{t("setup.step2.saveAndTest")}</span>
                    )}
                  </Button>
                </div>
              </form>

              {testResult && <ConnectionTestCard result={testResult} />}

              <div className="flex flex-col gap-2 border-t border-hairline-subtle pt-4">
                {testResult?.outcome === ConnectionOutcome.Refused && <p className="text-xs text-destructive">{t("setup.step3.refusedWarning")}</p>}
                <Button type="button" onClick={handleStartGoogleSignIn} disabled={!canLaunchGoogle} className="min-h-10 w-full">
                  <span>{t(isRecovery ? "setup.step3.button.recovery" : "setup.step3.button.bootstrap")}</span>
                  <ArrowRight aria-hidden="true" className="size-4" />
                </Button>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
