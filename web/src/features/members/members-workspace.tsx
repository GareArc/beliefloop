import { Authentication, type Member, MemberRole, Permission } from "@contracts/http"
import { Info, Loader2, Shield, ShieldAlert, UserCheck, Users, UserX } from "lucide-react"
import { useState } from "react"
import { hasCode } from "@/api/client"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { MemberAvatar } from "@/components/domain/member-avatar"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { useShell } from "@/features/shell/workbench-layout"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

function MemberRow({
  member,
  isSelf,
  isSimulated,
  isPending,
  onChangeRole,
  onToggleActive,
}: {
  member: Member
  isSelf: boolean
  isSimulated: boolean
  isPending: boolean
  onChangeRole: (role: MemberRole) => void
  onToggleActive: () => void
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-3 rounded-[10px] border px-4 py-3 transition-colors",
        member.isActive ? "border-hairline bg-card" : "border-hairline-subtle bg-inset opacity-80",
      )}
    >
      <MemberAvatar member={member} size="lg" />

      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="truncate text-sm font-semibold text-foreground">{member.name}</strong>
          {isSelf && <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-purple">You</span>}
          {!member.isActive && <span className="rounded-full bg-conflict-soft px-2 py-0.5 text-[11px] font-semibold text-conflict">Disabled</span>}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>{member.email ?? (isSimulated ? "Simulated account" : member.id)}</span>
          {member.title && (
            <>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              <span className="text-secondary-text">{member.title}</span>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={`Role for ${member.name}`}
          value={member.role}
          disabled={isPending}
          onChange={event => onChangeRole(event.target.value as MemberRole)}
          className="cursor-pointer rounded-[var(--radius)] border border-hairline bg-background px-2.5 py-1.5 text-xs font-medium text-foreground outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <option value={MemberRole.Admin}>Admin</option>
          <option value={MemberRole.Member}>Member</option>
        </select>

        {member.isActive ? (
          <Button size="sm" variant="ghost" disabled={isPending} onClick={onToggleActive} className="text-secondary-text hover:text-destructive">
            <UserX aria-hidden="true" className="size-3.5" />
            <span>Disable</span>
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={isPending} onClick={onToggleActive}>
            <UserCheck aria-hidden="true" className="size-3.5 text-green" />
            <span>Reactivate</span>
          </Button>
        )}
      </div>
    </div>
  )
}

export function MembersWorkspace() {
  const { menuButton } = useShell()
  const { session, member: currentViewer } = useViewer()
  const showToast = useUiStore(state => state.showToast)

  const canManageMembers = Boolean(session?.permissions.includes(Permission.ManageMembers))
  const isSimulated = session?.authentication === Authentication.Simulated

  const directoryQuery = useApiQuery("listMembers", undefined, { enabled: canManageMembers })
  const updateMutation = useApiMutation("updateMember")

  const [pendingMemberId, setPendingMemberId] = useState<string | null>(null)
  const [confirmDisable, setConfirmDisable] = useState<Member | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  if (!canManageMembers) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <header className="flex h-[var(--bar)] flex-none items-center gap-2 border-b border-hairline-subtle px-5">
          {menuButton}
          <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Members</h1>
        </header>
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={ShieldAlert}
            title="Admin access required"
            description="Only workspace Admins can view and manage member roles and account status."
          />
        </div>
      </div>
    )
  }

  const members = directoryQuery.data?.members ?? []
  const historical = directoryQuery.data?.historical ?? []
  const activeCount = members.filter(item => item.isActive).length
  const adminCount = members.filter(item => item.isActive && item.role === MemberRole.Admin).length

  const runUpdate = (target: Member, body: { role?: MemberRole; isActive?: boolean }, successMessage: string) => {
    setActionError(null)
    setPendingMemberId(target.id)
    updateMutation.mutate(
      { params: { memberId: target.id }, body },
      {
        onSuccess: () => {
          setConfirmDisable(null)
          showToast(successMessage)
        },
        onError: error => {
          if (hasCode(error, "conflict")) {
            setActionError(error.message || "At least one active Admin must remain in the workspace.")
          } else if (hasCode(error, "unsupported")) {
            setActionError(error.message || "Member updates are not supported for simulated accounts.")
          } else {
            setActionError(error.message)
          }
          showToast(error.message)
        },
        onSettled: () => setPendingMemberId(null),
      },
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Header bar */}
      <header className="flex h-[var(--bar)] flex-none items-center gap-2.5 border-b border-hairline-subtle px-5">
        {menuButton}
        <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Members</h1>
        {directoryQuery.data && (
          <span className="rounded-full bg-inset px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
            {activeCount} active · {adminCount} {adminCount === 1 ? "Admin" : "Admins"}
          </span>
        )}
      </header>

      <div className="bl-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-6 py-6">
          {isSimulated && (
            <div className="flex items-start gap-2.5 rounded-[10px] border border-hairline bg-inset px-4 py-3 text-xs text-secondary-text">
              <Info aria-hidden="true" className="mt-0.5 size-4 flex-none text-purple" />
              <span>
                This server is using simulated members. Role and account status changes require real Google sign-in accounts and will return an unsupported
                error here.
              </span>
            </div>
          )}

          {actionError && (
            <div role="alert" className="flex items-start gap-2 rounded-[8px] border border-destructive/25 bg-red-bg px-3.5 py-2.5 text-xs text-destructive">
              <Shield aria-hidden="true" className="mt-0.5 size-4 flex-none" />
              <span>{actionError}</span>
            </div>
          )}

          {directoryQuery.error && <ApiErrorBanner error={directoryQuery.error} onRetry={() => void directoryQuery.refetch()} />}

          {directoryQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              <span>Loading workspace members...</span>
            </div>
          ) : members.length > 0 ? (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold tracking-[0.02em] text-muted-foreground uppercase">Workspace accounts ({members.length})</h2>
                <span className="text-xs text-muted-foreground">Disabling an account ends its active sessions while keeping history</span>
              </div>
              <div className="flex flex-col gap-2">
                {members.map(item => (
                  <MemberRow
                    key={item.id}
                    member={item}
                    isSelf={item.id === currentViewer?.id}
                    isSimulated={isSimulated}
                    isPending={pendingMemberId === item.id && updateMutation.isPending}
                    onChangeRole={role => {
                      if (role === item.role) return
                      runUpdate(item, { role }, `Updated ${item.name} to ${role === MemberRole.Admin ? "Admin" : "Member"}`)
                    }}
                    onToggleActive={() => {
                      if (item.isActive) {
                        setConfirmDisable(item)
                      } else {
                        runUpdate(item, { isActive: true }, `Reactivated ${item.name}`)
                      }
                    }}
                  />
                ))}
              </div>
            </section>
          ) : (
            <EmptyState icon={Users} title="No workspace members found" />
          )}

          {/* Historical identities */}
          {historical.length > 0 && (
            <section className="space-y-2.5 border-t border-hairline-subtle pt-5">
              <div>
                <h2 className="text-xs font-semibold tracking-[0.02em] text-muted-foreground uppercase">Historical identities ({historical.length})</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Identities recorded before Google sign-in existed. Kept read-only for attribution and filtering; they cannot sign in or be mentioned.
                </p>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {historical.map(item => (
                  <div key={item.id} className="flex items-center justify-between gap-2 rounded-[8px] border border-hairline-subtle bg-inset px-3.5 py-2.5">
                    <span className="truncate text-sm font-medium text-secondary-text">{item.name}</span>
                    <span className="flex-none font-mono text-[11px] text-muted-foreground">{item.id}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Confirm disable modal */}
      <Modal
        open={Boolean(confirmDisable)}
        onOpenChange={open => !open && setConfirmDisable(null)}
        title={confirmDisable ? `Disable ${confirmDisable.name}?` : "Disable account?"}
        description="Confirm disabling this member account."
        modalStyle="compact"
      >
        <ModalBody className="space-y-2">
          <p className="text-sm leading-relaxed text-secondary-text">
            Disabling <strong>{confirmDisable?.name}</strong> immediately signs them out and prevents future access until reactivated. Their past comments,
            resolutions, and attributions remain intact.
          </p>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="outline" onClick={() => setConfirmDisable(null)}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={updateMutation.isPending || !confirmDisable}
            onClick={() => {
              if (!confirmDisable) return
              runUpdate(confirmDisable, { isActive: false }, `Disabled ${confirmDisable.name}`)
            }}
          >
            {updateMutation.isPending ? "Disabling..." : "Disable account"}
          </Button>
        </ModalFooter>
      </Modal>
    </div>
  )
}
