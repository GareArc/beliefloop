import { ApiErrorCode, ConnectionOutcome, type ConnectionTest, type SignInSettings } from "@beliefloop/contracts/http"
import { AlertCircle, ArrowRight, Check, Copy, Loader2, Trash2 } from "lucide-react"
import { type FormEvent, useState } from "react"
import { activateSignInSettingsUrl, hasCode } from "@/api/client"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { ConnectionTestCard } from "@/components/domain/connection-test-card"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { parseSignInError, signInErrorKeys } from "@/features/auth/setup-helpers"
import { describeSignInServerChanges } from "@/features/settings/settings-helpers"
import { ConflictNotice, ReadOnlyEncryptionBanner, SecretStateBadge, SettingsGroup } from "@/features/settings/settings-shared"
import { useI18n } from "@/i18n"
import { copyToClipboard } from "@/lib/clipboard"
import { useUiStore } from "@/store/ui"

function launchSignInActivation(): void {
  window.location.href = activateSignInSettingsUrl("/settings/sign-in")
}

export function SignInSettingsSection() {
  const { t } = useI18n()
  const { member, nameOf } = useViewer()
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)

  const settingsQuery = useApiQuery("getSignInSettings")
  const prepareMutation = useApiMutation("prepareSignInSettings")
  const testMutation = useApiMutation("testSignInSettings")
  const discardMutation = useApiMutation("discardSignInSettings")

  const [draftClientId, setDraftClientId] = useState<string | null>(null)
  const [draftAllowedDomain, setDraftAllowedDomain] = useState<string | null>(null)
  const [clientSecret, setClientSecret] = useState("")
  const [copiedCallback, setCopiedCallback] = useState(false)
  const [activeTest, setActiveTest] = useState<ConnectionTest | null>(null)
  const [preparedTest, setPreparedTest] = useState<ConnectionTest | null>(null)
  const [testingSubject, setTestingSubject] = useState<"active" | "prepared" | null>(null)
  const [conflictChanges, setConflictChanges] = useState<string[]>([])

  const signInErrorCode = typeof window !== "undefined" ? parseSignInError(window.location.search) : null
  const signInError = signInErrorCode ? signInErrorKeys(signInErrorCode) : null

  const settings = settingsQuery.data

  if (settingsQuery.isLoading && !settings) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
        <span>Loading sign-in settings…</span>
      </div>
    )
  }

  if (!settings) {
    return <ApiErrorBanner error={settingsQuery.error} onRetry={() => void settingsQuery.refetch()} />
  }

  const readOnly = !settings.canChange
  const clientId = draftClientId ?? settings.prepared?.clientId ?? settings.clientId
  const allowedDomain = draftAllowedDomain ?? settings.prepared?.allowedDomain ?? settings.allowedDomain
  const sameClientAsActive = clientId.trim() === settings.clientId
  const canPrepare =
    !readOnly &&
    clientId.trim().length > 0 &&
    allowedDomain.trim().length > 0 &&
    (clientSecret.trim().length > 0 || sameClientAsActive) &&
    !prepareMutation.isPending

  const prepared = settings.prepared
  const isPreparer = Boolean(prepared && member && prepared.preparedBy === member.id)
  const preparedIsStale = Boolean(prepared && prepared.baseVersion !== settings.version)

  const handleCopyCallback = async () => {
    const ok = await copyToClipboard(settings.callbackUrl)
    if (ok) {
      setCopiedCallback(true)
      window.setTimeout(() => setCopiedCallback(false), 1800)
    }
  }

  const handleConflict = async (snapshot: SignInSettings) => {
    const refreshed = await settingsQuery.refetch()
    if (refreshed.data) {
      setConflictChanges(describeSignInServerChanges(snapshot, refreshed.data))
    } else {
      setConflictChanges(["Another Admin updated sign-in settings. Reloaded latest version."])
    }
  }

  const handlePrepare = (event: FormEvent) => {
    event.preventDefault()
    if (!canPrepare) return
    const snapshot = settings
    setConflictChanges([])
    const trimmedSecret = clientSecret.trim()
    prepareMutation.mutate(
      {
        body: {
          expectedVersion: settings.version,
          clientId: clientId.trim(),
          allowedDomain: allowedDomain.trim().toLowerCase(),
          ...(trimmedSecret ? { clientSecret: { action: "replace" as const, value: trimmedSecret } } : {}),
        },
      },
      {
        onSuccess: () => {
          setClientSecret("")
          setDraftClientId(null)
          setDraftAllowedDomain(null)
          setPreparedTest(null)
          showToast("New sign-in configuration prepared. Test and sign in to activate.")
        },
        onError: error => {
          if (hasCode(error, ApiErrorCode.Conflict)) {
            void handleConflict(snapshot)
          } else {
            showErrorToast(error)
          }
        },
      },
    )
  }

  const handleTest = (subject: "active" | "prepared") => {
    setTestingSubject(subject)
    testMutation.mutate(
      { body: { subject } },
      {
        onSuccess: result => {
          if (subject === "active") setActiveTest(result)
          else setPreparedTest(result)
        },
        onError: error => showErrorToast(error),
        onSettled: () => setTestingSubject(null),
      },
    )
  }

  const handleDiscard = () => {
    discardMutation.mutate(
      { body: {} },
      {
        onSuccess: () => {
          setPreparedTest(null)
          setDraftClientId(null)
          setDraftAllowedDomain(null)
          setClientSecret("")
          showToast("Prepared sign-in configuration discarded")
        },
        onError: error => showErrorToast(error),
      },
    )
  }

  return (
    <div className="flex flex-col gap-6">
      {readOnly && <ReadOnlyEncryptionBanner />}

      {signInError && (
        <div role="alert" className="flex items-start gap-2.5 rounded-[8px] border border-destructive/25 bg-red-bg px-3.5 py-2.5 text-xs text-destructive">
          <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none" />
          <div className="space-y-0.5">
            <p className="font-semibold">{t(signInError.title)}</p>
            <p className="leading-relaxed text-secondary-text">{t(signInError.detail)} The previous sign-in remains active.</p>
          </div>
        </div>
      )}

      <ConflictNotice changes={conflictChanges} onDismiss={() => setConflictChanges([])} />

      {/* Group 1: Active sign-in */}
      <SettingsGroup title="Active sign-in">
        <div className="flex flex-col gap-3.5 p-4">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-xs sm:grid-cols-[minmax(0,1fr)_auto]">
            <div className="space-y-0.5">
              <dt className="text-muted-foreground">Google Client ID</dt>
              <dd className="break-all font-mono text-foreground">{settings.clientId}</dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-muted-foreground">Allowed domain</dt>
              <dd className="font-mono text-foreground">{settings.allowedDomain}</dd>
            </div>
            <div className="space-y-0.5 sm:col-span-2">
              <dt className="flex items-center gap-2 text-muted-foreground">
                <span>Callback URL</span>
                <Button type="button" variant="ghost" size="sm" className="h-5 px-1.5 text-[11px]" onClick={() => void handleCopyCallback()}>
                  {copiedCallback ? <Check aria-hidden="true" className="size-3 text-green" /> : <Copy aria-hidden="true" className="size-3" />}
                  <span>{copiedCallback ? "Copied" : "Copy"}</span>
                </Button>
              </dt>
              <dd className="break-all font-mono text-foreground">{settings.callbackUrl}</dd>
            </div>
          </dl>

          {activeTest && <ConnectionTestCard result={activeTest} />}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-subtle bg-inset/45 px-4 py-2.5">
          <SecretStateBadge state={settings.clientSecret} />
          <Button type="button" variant="outline" size="sm" disabled={testingSubject !== null} onClick={() => handleTest("active")}>
            {testingSubject === "active" ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
            <span>Test active</span>
          </Button>
        </div>
      </SettingsGroup>

      {/* Group 2: Prepared replacement */}
      {prepared && (
        <SettingsGroup title="Prepared replacement">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline-subtle bg-selected/55 px-4 py-2 text-xs text-secondary-text">
            <span>
              Prepared by <strong className="font-medium text-foreground">{nameOf(prepared.preparedBy)}</strong> <RelativeTime value={prepared.preparedAt} /> ·
              expires <RelativeTime value={prepared.expiresAt} />
            </span>
            <span className={preparedIsStale ? "font-medium text-warning" : "font-medium text-purple"}>
              {preparedIsStale ? "Outdated · prepare again" : "Waiting for activation"}
            </span>
          </div>

          <div className="flex flex-col gap-3.5 p-4">
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-xs sm:grid-cols-[minmax(0,1fr)_auto]">
              <div className="space-y-0.5">
                <dt className="text-muted-foreground">Client ID</dt>
                <dd className="break-all font-mono text-foreground">{prepared.clientId}</dd>
              </div>
              <div className="space-y-0.5">
                <dt className="text-muted-foreground">Allowed domain</dt>
                <dd className="font-mono text-foreground">{prepared.allowedDomain}</dd>
              </div>
            </dl>

            {!isPreparer && <p className="text-xs text-warning">Only {nameOf(prepared.preparedBy)} can activate this prepared change.</p>}

            {preparedTest && <ConnectionTestCard result={preparedTest} />}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-subtle bg-inset/45 px-4 py-2.5">
            <div>
              {!readOnly && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:bg-red-bg/50 hover:text-destructive"
                  disabled={discardMutation.isPending}
                  onClick={handleDiscard}
                >
                  <Trash2 aria-hidden="true" className="size-3.5" />
                  <span>{discardMutation.isPending ? "Discarding…" : "Discard"}</span>
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" disabled={testingSubject !== null} onClick={() => handleTest("prepared")}>
                {testingSubject === "prepared" ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
                <span>Test prepared</span>
              </Button>

              {!readOnly && (
                <Button
                  type="button"
                  size="sm"
                  disabled={!isPreparer || preparedIsStale || preparedTest?.outcome === ConnectionOutcome.Refused}
                  onClick={launchSignInActivation}
                >
                  <span>Activate with Google sign-in</span>
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </Button>
              )}
            </div>
          </div>
        </SettingsGroup>
      )}

      {/* Group 3: Prepare replacement form */}
      {!readOnly && (
        <SettingsGroup title={prepared ? "Update prepared" : "Prepare replacement"}>
          <form onSubmit={handlePrepare} className="flex flex-col gap-3.5 p-4">
            <Field label="Google Client ID" htmlFor="signin-client-id">
              <Input
                id="signin-client-id"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={clientId}
                onChange={event => setDraftClientId(event.target.value)}
                disabled={prepareMutation.isPending}
              />
            </Field>

            <Field
              label="Google Client Secret"
              htmlFor="signin-client-secret"
              hint={sameClientAsActive ? "Leave empty to keep the stored secret for this Client ID." : undefined}
            >
              <Input
                id="signin-client-secret"
                type="password"
                autoComplete="new-password"
                placeholder={sameClientAsActive ? "Leave blank to keep current secret" : "Enter OAuth client secret"}
                value={clientSecret}
                onChange={event => setClientSecret(event.target.value)}
                disabled={prepareMutation.isPending}
              />
            </Field>

            <Field
              label="Allowed domain"
              htmlFor="signin-allowed-domain"
              hint="Changing the domain ends sessions of members outside the new domain once activated."
            >
              <Input
                id="signin-allowed-domain"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={allowedDomain}
                onChange={event => setDraftAllowedDomain(event.target.value)}
                disabled={prepareMutation.isPending}
              />
            </Field>

            <div className="flex justify-end gap-2 pt-1">
              {(draftClientId !== null || draftAllowedDomain !== null || clientSecret.length > 0) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={prepareMutation.isPending}
                  onClick={() => {
                    setDraftClientId(null)
                    setDraftAllowedDomain(null)
                    setClientSecret("")
                    setConflictChanges([])
                  }}
                >
                  Discard
                </Button>
              )}
              <Button type="submit" size="sm" disabled={!canPrepare}>
                {prepareMutation.isPending ? "Preparing…" : prepared ? "Update prepared" : "Prepare sign-in"}
              </Button>
            </div>
          </form>
        </SettingsGroup>
      )}
    </div>
  )
}
