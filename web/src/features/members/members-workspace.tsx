import { Authentication, type Member, MemberRole, Permission } from "@beliefloop/contracts/http"
import { ArrowUpDown, ChevronRight, Loader2, MoreHorizontal, Search, Shield, ShieldAlert, UserCheck, Users, UserX, X } from "lucide-react"
import { useMemo, useState } from "react"
import { hasCode } from "@/api/client"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { MemberAvatar } from "@/components/domain/member-avatar"
import { ConfirmDialog } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Dropdown, DropdownItem, DropdownLabel, DropdownRadioGroup, DropdownRadioItem, DropdownSeparator } from "@/components/ui/dropdown-menu"
import { EmptyState } from "@/components/ui/empty-state"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { filterAndSortMembers, MEMBER_SORT_LABELS, type MemberFilter, type MemberSort, memberSummaryCounts } from "@/features/members/members-utils"
import { useShell } from "@/features/shell/workbench-layout"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

function MemberStatusCell({ isActive }: { isActive: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs", isActive ? "text-secondary-text" : "font-medium text-destructive")}>
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", isActive ? "bg-green" : "bg-destructive")} />
      <span>{isActive ? "Active" : "Disabled"}</span>
    </span>
  )
}

function MemberTableRow({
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
  const emailLabel = member.email ?? (isSimulated ? "Simulated account" : member.id)
  const nextRole = member.role === MemberRole.Admin ? MemberRole.Member : MemberRole.Admin

  return (
    <tr className={cn("border-b border-hairline-subtle transition-colors last:border-b-0 hover:bg-hover/55", !member.isActive && "bg-inset/45 opacity-80")}>
      {/* Member */}
      <td className="py-2.5 pr-3 pl-4 align-middle">
        <div className="flex min-w-0 items-center gap-2.5">
          <MemberAvatar member={member} size="sm" />
          <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            <span title={member.name} className="truncate text-sm font-medium text-foreground">
              {member.name}
            </span>
            {isSelf && <span className="flex-none text-[11px] font-medium text-purple">You</span>}
          </span>
        </div>
      </td>

      {/* Email */}
      <td className="px-2.5 py-2.5 align-middle">
        <span title={emailLabel} className="block truncate text-xs text-muted-foreground">
          {emailLabel}
        </span>
      </td>

      {/* Title */}
      <td className="px-2.5 py-2.5 align-middle">
        {member.title ? (
          <span title={member.title} className="block truncate text-xs text-secondary-text">
            {member.title}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground/60">—</span>
        )}
      </td>

      {/* Role */}
      <td className="whitespace-nowrap px-2.5 py-2.5 align-middle">
        <Select value={member.role} disabled={isPending} onValueChange={value => onChangeRole(value as MemberRole)}>
          <SelectTrigger aria-label={`Role for ${member.name}`} variant="outline" size="sm" className="h-7 w-[100px] text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value={MemberRole.Admin}>Admin</SelectItem>
            <SelectItem value={MemberRole.Member}>Member</SelectItem>
          </SelectContent>
        </Select>
      </td>

      {/* Status */}
      <td className="whitespace-nowrap px-2.5 py-2.5 align-middle">
        <MemberStatusCell isActive={member.isActive} />
      </td>

      {/* Actions */}
      <td className="whitespace-nowrap py-2.5 pr-3 pl-2 text-right align-middle">
        <Dropdown
          align="end"
          trigger={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Actions for ${member.name}`}
              disabled={isPending}
              className="size-7 p-0 text-muted-foreground hover:text-foreground"
            >
              <MoreHorizontal aria-hidden="true" className="size-4" />
            </Button>
          }
        >
          <DropdownItem icon={Shield} disabled={isPending} onSelect={() => onChangeRole(nextRole)}>
            {nextRole === MemberRole.Admin ? "Promote to Admin" : "Change to Member"}
          </DropdownItem>
          <DropdownSeparator />
          {member.isActive ? (
            <DropdownItem icon={UserX} danger disabled={isPending} onSelect={onToggleActive}>
              Disable account…
            </DropdownItem>
          ) : (
            <DropdownItem icon={UserCheck} disabled={isPending} onSelect={onToggleActive}>
              Reactivate account
            </DropdownItem>
          )}
        </Dropdown>
      </td>
    </tr>
  )
}

export function MembersWorkspace() {
  const { menuButton, statusIndicator } = useShell()
  const { session, member: currentViewer } = useViewer()
  const showToast = useUiStore(state => state.showToast)

  const canManageMembers = Boolean(session?.permissions.includes(Permission.ManageMembers))
  const isSimulated = session?.authentication === Authentication.Simulated

  const directoryQuery = useApiQuery("listMembers", undefined, { enabled: canManageMembers })
  const updateMutation = useApiMutation("updateMember")

  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<MemberFilter>("all")
  const [sort, setSort] = useState<MemberSort>("role")
  const [historicalOpen, setHistoricalOpen] = useState(true)
  const [pendingMemberId, setPendingMemberId] = useState<string | null>(null)
  const [confirmDisable, setConfirmDisable] = useState<Member | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const members = useMemo(() => directoryQuery.data?.members ?? [], [directoryQuery.data?.members])
  const historical = useMemo(() => directoryQuery.data?.historical ?? [], [directoryQuery.data?.historical])
  const counts = useMemo(() => memberSummaryCounts(members), [members])
  const visibleMembers = useMemo(() => filterAndSortMembers(members, { query, filter, sort }), [filter, members, query, sort])
  const isFiltered = query.trim().length > 0 || filter !== "all"

  if (!canManageMembers) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <header className="flex h-[var(--bar)] flex-none items-center gap-2 border-b border-hairline-subtle px-5">
          {menuButton}
          <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Members</h1>
          <div className="ml-auto flex items-center">{statusIndicator}</div>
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

  const clearFilters = () => {
    setQuery("")
    setFilter("all")
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Header bar */}
      <header className="flex h-[var(--bar)] flex-none items-center gap-2.5 border-b border-hairline-subtle px-5">
        {menuButton}
        <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Members</h1>
        {directoryQuery.data && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {counts.active} active · {counts.admins} {counts.admins === 1 ? "Admin" : "Admins"}
          </span>
        )}
        <div className="ml-auto flex items-center">{statusIndicator}</div>
      </header>

      <div className="bl-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-6 py-6">
          {/* Compact context strip */}
          <p className="text-xs text-muted-foreground">
            {isSimulated
              ? "Preview mode uses simulated accounts. Role and status changes require Google sign-in."
              : "Manage workspace roles and account status. Disabling an account ends active sessions while preserving attribution history."}
          </p>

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
            <>
              {/* Search / Filter / Sort toolbar */}
              <div className="flex flex-wrap items-center gap-2">
                <label className="relative flex min-h-8 min-w-[200px] flex-1 items-center gap-2 rounded-[var(--radius)] bg-input px-2.5 text-muted-foreground focus-within:outline-2 focus-within:outline-[var(--focus)]">
                  <Search aria-hidden="true" className="size-3.5 flex-none" />
                  <span className="sr-only">Filter members by name, email, or title</span>
                  <input
                    type="search"
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    placeholder="Filter by name, email, or title…"
                    className="w-full min-w-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setQuery("")}
                      className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <X aria-hidden="true" className="size-3" />
                    </button>
                  )}
                </label>

                <ToggleGroup
                  type="single"
                  aria-label="Filter members"
                  value={filter}
                  onValueChange={next => {
                    if (next === "all" || next === "admins" || next === "active" || next === "disabled") setFilter(next)
                  }}
                  className="inline-flex items-center gap-0.5 rounded-[7px] bg-inset p-0.5"
                >
                  <ToggleGroupItem
                    value="all"
                    className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                  >
                    All <span className="ml-1 text-[11px] text-muted-foreground tabular-nums">{counts.total}</span>
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="admins"
                    className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                  >
                    Admins <span className="ml-1 text-[11px] text-muted-foreground tabular-nums">{counts.admins}</span>
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="active"
                    className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                  >
                    Active <span className="ml-1 text-[11px] text-muted-foreground tabular-nums">{counts.active}</span>
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="disabled"
                    className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                  >
                    Disabled <span className="ml-1 text-[11px] text-muted-foreground tabular-nums">{counts.disabled}</span>
                  </ToggleGroupItem>
                </ToggleGroup>

                <Dropdown
                  align="end"
                  trigger={
                    <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-xs font-medium text-secondary-text">
                      <ArrowUpDown aria-hidden="true" className="size-3.5" />
                      <span>{MEMBER_SORT_LABELS[sort]}</span>
                    </Button>
                  }
                >
                  <DropdownLabel>Sort by</DropdownLabel>
                  <DropdownRadioGroup value={sort} onValueChange={next => setSort(next as MemberSort)}>
                    {(Object.keys(MEMBER_SORT_LABELS) as MemberSort[]).map(key => (
                      <DropdownRadioItem key={key} value={key}>
                        {MEMBER_SORT_LABELS[key]}
                      </DropdownRadioItem>
                    ))}
                  </DropdownRadioGroup>
                </Dropdown>
              </div>

              {isFiltered && (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="tabular-nums">
                    Showing {visibleMembers.length} of {members.length} members
                  </span>
                  <button type="button" onClick={clearFilters} className="cursor-pointer font-medium text-purple hover:underline">
                    Reset filters
                  </button>
                </div>
              )}

              {/* High-density members table */}
              <div className="overflow-hidden rounded-[10px] border border-hairline bg-card">
                {visibleMembers.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[680px] table-fixed border-collapse text-left">
                      <colgroup>
                        <col />
                        <col className="w-[196px]" />
                        <col className="w-[144px]" />
                        <col className="w-[116px]" />
                        <col className="w-[92px]" />
                        <col className="w-[52px]" />
                      </colgroup>
                      <thead>
                        <tr className="border-b border-hairline-subtle bg-inset/70 text-[11px] font-semibold tracking-[0.02em] text-muted-foreground uppercase">
                          <th scope="col" className="py-2 pr-3 pl-4 whitespace-nowrap">
                            Member
                          </th>
                          <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                            Email
                          </th>
                          <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                            Title
                          </th>
                          <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                            Role
                          </th>
                          <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                            Status
                          </th>
                          <th scope="col" className="py-2 pr-3 pl-2 text-right">
                            <span className="sr-only">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleMembers.map(item => (
                          <MemberTableRow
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
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
                    <p className="text-sm font-medium text-foreground">No members match your filter</p>
                    <p className="text-xs text-muted-foreground">Try a different keyword or reset the active filter.</p>
                    <Button size="sm" variant="outline" onClick={clearFilters} className="mt-1">
                      Reset filters
                    </Button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <EmptyState icon={Users} title="No workspace members found" />
          )}

          {/* Historical identities */}
          {historical.length > 0 && (
            <Collapsible open={historicalOpen} onOpenChange={setHistoricalOpen} className="pt-2">
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold tracking-[0.02em] text-muted-foreground uppercase transition-colors hover:text-foreground [&[data-state=open]>svg]:rotate-90"
                >
                  <ChevronRight aria-hidden="true" className="size-3.5 transition-transform duration-150" />
                  <span>Historical identities ({historical.length})</span>
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2.5 space-y-2">
                <p className="text-xs text-muted-foreground">
                  Identities recorded before Google sign-in existed. Kept read-only for attribution and filtering; they cannot sign in or be mentioned.
                </p>
                <div className="divide-y divide-hairline-subtle overflow-hidden rounded-[10px] border border-hairline-subtle bg-card">
                  {historical.map(item => (
                    <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <span className="truncate text-sm font-medium text-secondary-text">{item.name}</span>
                      <span className="flex-none font-mono text-xs text-muted-foreground">{item.id}</span>
                    </div>
                  ))}
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      </div>

      {/* Confirm disable dialog */}
      <ConfirmDialog
        open={Boolean(confirmDisable)}
        onOpenChange={open => !open && setConfirmDisable(null)}
        title={confirmDisable ? `Disable ${confirmDisable.name}?` : "Disable account?"}
        description={
          <>
            Disabling <strong>{confirmDisable?.name}</strong> immediately signs them out and prevents future access until reactivated. Their past comments,
            resolutions, and attributions remain intact.
          </>
        }
        confirmLabel={updateMutation.isPending ? "Disabling..." : "Disable account"}
        destructive
        pending={updateMutation.isPending}
        onConfirm={() => {
          if (!confirmDisable) return
          runUpdate(confirmDisable, { isActive: false }, `Disabled ${confirmDisable.name}`)
        }}
      />
    </div>
  )
}
