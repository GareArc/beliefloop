import { Classification, ReviewDelivery } from "@beliefloop/contracts"
import { FindingSort, FindingStatus } from "@beliefloop/contracts/http"
import type { ApiInput } from "@/api/client"

export type FindingFilterQuery = NonNullable<ApiInput<"countFindings">["query"]>

export type FindingsViewFilters = {
  text: string
  delivery?: ReviewDelivery
  classification?: Classification
  status?: FindingStatus
  unread?: boolean
  topic?: string
  untagged?: boolean
  participant?: string
  fromDate: string
  toDate: string
  sort: FindingSort
}

export const DEFAULT_FINDINGS_FILTERS: FindingsViewFilters = {
  text: "",
  fromDate: "",
  toDate: "",
  sort: FindingSort.Newest,
}

export function toUtcRangeStart(dateStr: string): string | undefined {
  if (!dateStr) return undefined
  const date = new Date(`${dateStr}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

export function toUtcRangeEnd(dateStr: string): string | undefined {
  if (!dateStr) return undefined
  const date = new Date(`${dateStr}T23:59:59.999Z`)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

export function toApiFindingFilters(filters: FindingsViewFilters, mode: "inbox" | "all"): FindingFilterQuery {
  if (mode === "inbox") {
    return {
      delivery: ReviewDelivery.Notify,
      ...(filters.unread !== undefined && { unread: filters.unread }),
      ...(filters.topic && { topic: filters.topic }),
      ...(filters.text.trim() && { text: filters.text.trim() }),
    }
  }
  return {
    ...(filters.text.trim() && { text: filters.text.trim() }),
    ...(filters.delivery && { delivery: filters.delivery }),
    ...(filters.classification && { classification: filters.classification }),
    ...(filters.status && { status: filters.status }),
    ...(filters.unread !== undefined && { unread: filters.unread }),
    ...(filters.topic && { topic: filters.topic }),
    ...(filters.untagged && { untagged: true }),
    ...(filters.participant && { participant: filters.participant }),
    ...(toUtcRangeStart(filters.fromDate) && { from: toUtcRangeStart(filters.fromDate) }),
    ...(toUtcRangeEnd(filters.toDate) && { to: toUtcRangeEnd(filters.toDate) }),
  }
}

export function countActiveFilterDimensions(filters: FindingsViewFilters): number {
  let count = 0
  if (filters.delivery) count += 1
  if (filters.classification) count += 1
  if (filters.status) count += 1
  if (filters.unread !== undefined) count += 1
  if (filters.untagged) count += 1
  if (filters.participant) count += 1
  if (filters.fromDate || filters.toDate) count += 1
  return count
}

export const DELIVERY_LABELS: Record<ReviewDelivery, string> = {
  [ReviewDelivery.Notify]: "Priority",
  [ReviewDelivery.Board]: "Ordinary",
}

export const CLASSIFICATION_LABELS: Record<Classification, string> = {
  [Classification.Difference]: "Difference",
  [Classification.OpenQuestion]: "Open question",
}

export const FINDING_STATUS_LABELS: Record<FindingStatus, string> = {
  [FindingStatus.Open]: "Open",
  [FindingStatus.Resolved]: "Resolved",
}

export const SORT_LABELS: Record<FindingSort, string> = {
  [FindingSort.Newest]: "Newest first",
  [FindingSort.Oldest]: "Oldest first",
  [FindingSort.LastResolved]: "Recently resolved",
}
