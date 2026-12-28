import type { DocumentView } from "@beliefloop/contracts/http"

export type DocumentFilter = "all" | "guidance" | "attention"
export type DocumentSort = "updated" | "name" | "beliefs" | "versions"

export const DOCUMENT_SORT_LABELS: Record<DocumentSort, string> = {
  updated: "Recently updated",
  name: "Name (A–Z)",
  beliefs: "Most Beliefs",
  versions: "Most versions",
}

export function documentNeedsAttention(doc: DocumentView): boolean {
  const latest = doc.versions[0]
  if (!latest) return false
  return latest.status.state === "failed" || latest.status.state === "degraded" || latest.status.reason === "failed" || Boolean(latest.processing.failure)
}

export function documentSummaryCounts(documents: readonly DocumentView[]): {
  total: number
  guidance: number
  attention: number
} {
  let guidance = 0
  let attention = 0
  for (const doc of documents) {
    if (doc.guidance) guidance += 1
    if (documentNeedsAttention(doc)) attention += 1
  }
  return { total: documents.length, guidance, attention }
}

const compareName = (a: DocumentView, b: DocumentView) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })

export function filterAndSortDocuments(
  documents: readonly DocumentView[],
  { query, filter, sort }: { query: string; filter: DocumentFilter; sort: DocumentSort },
): DocumentView[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)

  const filtered = documents.filter(doc => {
    if (filter === "guidance" && !doc.guidance) return false
    if (filter === "attention" && !documentNeedsAttention(doc)) return false
    if (terms.length > 0) {
      const lower = doc.name.toLowerCase()
      if (!terms.every(term => lower.includes(term))) return false
    }
    return true
  })

  return filtered.toSorted((a, b) => {
    const latestA = a.versions[0]!
    const latestB = b.versions[0]!
    switch (sort) {
      case "name":
        return compareName(a, b)
      case "beliefs": {
        const diff = latestB.beliefCount - latestA.beliefCount
        return diff !== 0 ? diff : compareName(a, b)
      }
      case "versions": {
        const diff = b.versions.length - a.versions.length
        return diff !== 0 ? diff : compareName(a, b)
      }
      case "updated": {
        const diff = Date.parse(latestB.addedAt) - Date.parse(latestA.addedAt)
        return diff !== 0 ? diff : compareName(a, b)
      }
    }
  })
}

export function defaultComparePair(doc: DocumentView): { from: number; to: number } | null {
  if (doc.versions.length < 2) return null
  // Versions are ordered newest-first in DocumentView.
  const to = doc.versions[0]!.version
  const from = doc.versions[1]!.version
  return { from, to }
}
