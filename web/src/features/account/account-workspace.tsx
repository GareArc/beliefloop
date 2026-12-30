import { Authentication, type NotificationKind } from "@beliefloop/contracts/http"
import { Loader2, LogOut } from "lucide-react"
import { useState } from "react"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { MemberAvatar } from "@/components/domain/member-avatar"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Field, Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { SettingsGroup } from "@/features/settings/settings-shared"
import { useShell } from "@/features/shell/workbench-layout"
import { normalizeLocale } from "@/i18n/catalog"
import { useUiStore } from "@/store/ui"

const FOLLOW_BROWSER = "__browser__"

const LANGUAGE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: FOLLOW_BROWSER, label: "Follow browser preference" },
  { value: "en", label: "English (en)" },
  { value: "zh-CN", label: "简体中文 (zh-CN)" },
]

const COMMON_TIME_ZONES: ReadonlyArray<{ value: string; label: string }> = [
  { value: FOLLOW_BROWSER, label: "Follow browser preference" },
  { value: "UTC", label: "UTC" },
  { value: "Asia/Shanghai", label: "Asia/Shanghai (China)" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo (Japan)" },
  { value: "Asia/Singapore", label: "Asia/Singapore" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles (US Pacific)" },
  { value: "America/New_York", label: "America/New_York (US Eastern)" },
  { value: "Europe/London", label: "Europe/London (UK)" },
  { value: "Europe/Berlin", label: "Europe/Berlin (Central Europe)" },
  { value: "Australia/Sydney", label: "Australia/Sydney" },
]

function detectBrowserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null
  } catch {
    return null
  }
}

const NOTIFICATION_LABELS: Record<NotificationKind, string> = {
  finding_published: "Priority finding published",
  pinned_topic: "Pinned topic update",
  mentioned: "Mentioned in discussion",
  ticket_resolved: "Ticket resolved",
  conclusion_admitted: "Conclusion recorded as Belief",
  conclusion_failed: "Conclusion processing failed",
  intake_failed: "Source sync failed (Admin)",
  role_changed: "Role changed",
}

export function AccountWorkspace() {
  const { menuButton, statusIndicator } = useShell()
  const { session, member } = useViewer()
  const setLocale = useUiStore(state => state.setLocale)
  const setTimeZone = useUiStore(state => state.setTimeZone)
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)

  const profileQuery = useApiQuery("getProfile", undefined, { enabled: Boolean(session) })
  const prefsQuery = useApiQuery("getPreferences", undefined, { enabled: Boolean(session) })
  const notifPrefsQuery = useApiQuery("getNotificationPreferences", undefined, { enabled: Boolean(session) })
  const sessionsQuery = useApiQuery("listSessions", { query: { limit: 20 } }, { enabled: Boolean(session) })

  const updateProfile = useApiMutation("updateProfile")
  const updatePrefs = useApiMutation("updatePreferences")
  const updateNotifPrefs = useApiMutation("updateNotificationPreferences")
  const endSession = useApiMutation("endSession")
  const endOtherSessions = useApiMutation("endOtherSessions")

  const [draftDisplayName, setDraftDisplayName] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState<string | null>(null)
  const [draftLanguage, setDraftLanguage] = useState<string | null>(null)
  const [draftTimeZone, setDraftTimeZone] = useState<string | null>(null)

  if (!session || !member) return null

  const isSimulated = session.authentication === Authentication.Simulated
  const serverDisplayName = profileQuery.data?.displayName ?? ""
  const serverTitle = profileQuery.data?.member.title ?? member.title ?? ""
  const displayName = draftDisplayName ?? serverDisplayName
  const title = draftTitle ?? serverTitle
  const profileDirty = displayName.trim() !== serverDisplayName.trim() || title.trim() !== serverTitle.trim()

  const serverLanguage = prefsQuery.data?.language ?? FOLLOW_BROWSER
  const languageValue = draftLanguage ?? serverLanguage
  const serverTimeZone = prefsQuery.data?.timeZone ?? FOLLOW_BROWSER
  const timeZoneValue = draftTimeZone ?? serverTimeZone
  const prefsDirty = languageValue !== serverLanguage || timeZoneValue !== serverTimeZone

  const browserTimeZone = detectBrowserTimeZone()
  const extraTimeZones = [serverTimeZone, browserTimeZone].filter((tz): tz is string =>
    Boolean(tz && tz !== FOLLOW_BROWSER && !COMMON_TIME_ZONES.some(option => option.value === tz)),
  )
  const timeZoneOptions = [...COMMON_TIME_ZONES, ...Array.from(new Set(extraTimeZones)).map(tz => ({ value: tz, label: tz }))]

  const handleSaveProfile = () => {
    updateProfile.mutate(
      {
        body: {
          displayName: displayName.trim() || null,
          title: title.trim() || null,
        },
      },
      {
        onSuccess: () => {
          setDraftDisplayName(null)
          setDraftTitle(null)
          showToast("Profile updated")
        },
        onError: error => showErrorToast(error),
      },
    )
  }

  const handleSavePrefs = () => {
    const nextLang = languageValue === FOLLOW_BROWSER ? null : languageValue
    const nextTz = timeZoneValue === FOLLOW_BROWSER ? null : timeZoneValue
    updatePrefs.mutate(
      {
        body: {
          language: nextLang,
          timeZone: nextTz,
        },
      },
      {
        onSuccess: saved => {
          setDraftLanguage(null)
          setDraftTimeZone(null)
          setLocale(normalizeLocale(saved.language))
          setTimeZone(saved.timeZone)
          showToast("Preferences saved")
        },
        onError: error => showErrorToast(error),
      },
    )
  }

  const handleToggleNotif = (kind: NotificationKind, enabled: boolean) => {
    updateNotifPrefs.mutate(
      { body: { inApp: { [kind]: enabled } } },
      {
        onError: error => showErrorToast(error),
      },
    )
  }

  const handleEndSession = (sessionId: string, isCurrent: boolean) => {
    endSession.mutate(
      { params: { sessionId }, body: {} },
      {
        onSuccess: () => {
          if (isCurrent) {
            window.location.reload()
          } else {
            showToast("Session ended")
          }
        },
        onError: error => showErrorToast(error),
      },
    )
  }

  const handleEndOtherSessions = () => {
    endOtherSessions.mutate(
      { body: {} },
      {
        onSuccess: ({ ended }) => showToast(`Ended ${ended} other session${ended === 1 ? "" : "s"}`),
        onError: error => showErrorToast(error),
      },
    )
  }

  const sessions = sessionsQuery.data?.items ?? []
  const hasOtherSessions = sessions.some(item => !item.isCurrent)

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <header className="flex h-[var(--bar)] flex-none items-center gap-2 border-b border-hairline-subtle px-5">
        {menuButton}
        <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Account & preferences</h1>
        <div className="ml-auto flex items-center">{statusIndicator}</div>
      </header>

      <div className="bl-scroll flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6 pb-16">
          <ApiErrorBanner error={profileQuery.error ?? prefsQuery.error ?? notifPrefsQuery.error ?? sessionsQuery.error} />

          {/* Group 1: Profile */}
          <SettingsGroup title="Profile">
            <div className="flex items-center gap-3 border-b border-hairline-subtle px-4 py-3">
              <MemberAvatar member={member} size="lg" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-foreground">{member.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {member.email ?? (isSimulated ? "Preview account" : member.id)} · {member.role === "admin" ? "Admin" : "Member"}
                </p>
              </div>
            </div>

            {isSimulated ? (
              <p className="px-4 py-3 text-xs text-muted-foreground">Profile editing is unavailable in preview mode.</p>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
                  <Field
                    label="Display name"
                    htmlFor="account-display-name"
                    hint={profileQuery.data?.googleName ? `Empty uses ${profileQuery.data.googleName}` : undefined}
                  >
                    <Input id="account-display-name" maxLength={80} value={displayName} onChange={event => setDraftDisplayName(event.target.value)} />
                  </Field>
                  <Field label="Title" htmlFor="account-title">
                    <Input id="account-title" maxLength={80} value={title} onChange={event => setDraftTitle(event.target.value)} />
                  </Field>
                </div>
                <div className="flex items-center justify-end gap-2 border-t border-hairline-subtle bg-inset/45 px-4 py-2.5">
                  {profileDirty && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={updateProfile.isPending}
                      onClick={() => {
                        setDraftDisplayName(null)
                        setDraftTitle(null)
                      }}
                    >
                      Discard
                    </Button>
                  )}
                  <Button type="button" size="sm" disabled={!profileDirty || updateProfile.isPending} onClick={handleSaveProfile}>
                    {updateProfile.isPending ? "Saving…" : "Save profile"}
                  </Button>
                </div>
              </>
            )}
          </SettingsGroup>

          {/* Group 2: Language & time zone */}
          <SettingsGroup title="Language & time zone">
            {prefsQuery.isLoading && !prefsQuery.data ? (
              <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                <span>Loading preferences…</span>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
                  <Field label="Language" htmlFor="account-language">
                    <Select value={languageValue} onValueChange={setDraftLanguage}>
                      <SelectTrigger id="account-language" variant="outline">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {LANGUAGE_OPTIONS.map(option => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>

                  <Field label="Time zone" htmlFor="account-timezone">
                    <Select value={timeZoneValue} onValueChange={setDraftTimeZone}>
                      <SelectTrigger id="account-timezone" variant="outline">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {timeZoneOptions.map(option => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>

                <div className="flex items-center justify-end gap-2 border-t border-hairline-subtle bg-inset/45 px-4 py-2.5">
                  {prefsDirty && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={updatePrefs.isPending}
                      onClick={() => {
                        setDraftLanguage(null)
                        setDraftTimeZone(null)
                      }}
                    >
                      Discard
                    </Button>
                  )}
                  <Button type="button" size="sm" disabled={!prefsDirty || updatePrefs.isPending} onClick={handleSavePrefs}>
                    {updatePrefs.isPending ? "Saving…" : "Save"}
                  </Button>
                </div>
              </>
            )}
          </SettingsGroup>

          {/* Group 3: In-app notifications */}
          <SettingsGroup title="In-app notifications">
            {notifPrefsQuery.isLoading && !notifPrefsQuery.data ? (
              <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                <span>Loading notification settings…</span>
              </div>
            ) : notifPrefsQuery.data ? (
              <div className="divide-y divide-hairline-subtle">
                {(Object.keys(NOTIFICATION_LABELS) as NotificationKind[]).map(kind => {
                  const label = NOTIFICATION_LABELS[kind]
                  const checked = notifPrefsQuery.data.inApp[kind] ?? true
                  return (
                    <div key={kind} className="flex items-center justify-between gap-4 px-4 py-2.5">
                      <span className="text-sm text-foreground">{label}</span>
                      <Switch label={label} checked={checked} disabled={updateNotifPrefs.isPending} onCheckedChange={next => handleToggleNotif(kind, next)} />
                    </div>
                  )
                })}
              </div>
            ) : null}
          </SettingsGroup>

          {/* Group 4: Active sessions */}
          <SettingsGroup title="Active sessions">
            {sessions.length === 0 ? (
              <p className="px-4 py-3 text-xs text-muted-foreground">
                {isSimulated ? "Preview accounts do not hold browser sessions." : "No active sessions."}
              </p>
            ) : (
              <>
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-hairline-subtle bg-inset/70 text-left text-[11px] font-semibold tracking-[0.02em] text-muted-foreground uppercase">
                      <th className="px-4 py-2">Session</th>
                      <th className="px-4 py-2">Started</th>
                      <th className="px-4 py-2">Expires</th>
                      {!isSimulated && <th className="w-[100px] px-4 py-2 text-right">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline-subtle">
                    {sessions.map(item => (
                      <tr key={item.id} className="transition-colors hover:bg-hover/40">
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-foreground">{item.id.slice(0, 12)}</span>
                            {item.isCurrent && (
                              <span className="inline-flex items-center gap-1.5 text-secondary-text">
                                <span aria-hidden="true" className="size-1.5 rounded-full bg-green" />
                                <span>Current</span>
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-muted-foreground">
                          <RelativeTime value={item.startedAt} />
                        </td>
                        <td className="px-4 py-2.5 text-muted-foreground">
                          <RelativeTime value={item.expiresAt} />
                        </td>
                        {!isSimulated && (
                          <td className="px-4 py-2.5 text-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={endSession.isPending}
                              onClick={() => handleEndSession(item.id, item.isCurrent)}
                            >
                              {item.isCurrent ? "Sign out" : "End"}
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>

                {!isSimulated && hasOtherSessions && (
                  <div className="flex items-center justify-between gap-2 border-t border-hairline-subtle bg-inset/45 px-4 py-2.5">
                    <span className="text-xs text-muted-foreground">{sessions.length} active</span>
                    <Button type="button" variant="outline" size="sm" disabled={endOtherSessions.isPending} onClick={handleEndOtherSessions}>
                      <LogOut aria-hidden="true" className="size-3.5" />
                      <span>Sign out others</span>
                    </Button>
                  </div>
                )}
              </>
            )}
          </SettingsGroup>
        </div>
      </div>
    </div>
  )
}
