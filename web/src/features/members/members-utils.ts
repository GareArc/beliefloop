import type { Member } from "../../../../contracts/http"

export type MemberFilter = "all" | "admins" | "active" | "disabled"
export type MemberSort = "role" | "name" | "status"

export const MEMBER_SORT_LABELS: Record<MemberSort, string> = {
  role: "Admins first",
  name: "Name (A–Z)",
  status: "Active first",
}

export function memberSummaryCounts(members: readonly Member[]): {
  total: number
  admins: number
  active: number
  disabled: number
} {
  let admins = 0
  let active = 0
  let disabled = 0
  for (const member of members) {
    if (member.role === "admin") admins += 1
    if (member.isActive) active += 1
    else disabled += 1
  }
  return { total: members.length, admins, active, disabled }
}

const compareMemberName = (a: Member, b: Member) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })

export function filterAndSortMembers(members: readonly Member[], { query, filter, sort }: { query: string; filter: MemberFilter; sort: MemberSort }): Member[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)

  const filtered = members.filter(member => {
    if (filter === "admins" && member.role !== "admin") return false
    if (filter === "active" && !member.isActive) return false
    if (filter === "disabled" && member.isActive) return false
    if (terms.length > 0) {
      const haystack = `${member.name} ${member.email ?? ""} ${member.title ?? ""} ${member.id}`.toLowerCase()
      if (!terms.every(term => haystack.includes(term))) return false
    }
    return true
  })

  return filtered.toSorted((a, b) => {
    switch (sort) {
      case "name":
        return compareMemberName(a, b)
      case "status": {
        const activeDiff = Number(b.isActive) - Number(a.isActive)
        if (activeDiff !== 0) return activeDiff
        return compareMemberName(a, b)
      }
      case "role": {
        const roleDiff = Number(b.role === "admin") - Number(a.role === "admin")
        if (roleDiff !== 0) return roleDiff
        const activeDiff = Number(b.isActive) - Number(a.isActive)
        if (activeDiff !== 0) return activeDiff
        return compareMemberName(a, b)
      }
    }
  })
}
