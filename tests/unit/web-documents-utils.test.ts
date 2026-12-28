import { describe, expect, test } from "bun:test"
import { DocumentAction, type DocumentView, OperationalState } from "../../contracts/http"
import {
  defaultComparePair,
  documentNeedsAttention,
  documentSummaryCounts,
  filterAndSortDocuments,
} from "../../web/src/features/sources/documents-utils"

function makeDoc(
  overrides: Partial<DocumentView> & {
    name: string
    latestAddedAt?: string
    beliefCount?: number
    versionCount?: number
    state?: OperationalState
    reason?: DocumentView["versions"][number]["status"]["reason"]
    failed?: boolean
  },
): DocumentView {
  const versionCount = overrides.versionCount ?? 1
  const latestAddedAt = overrides.latestAddedAt ?? "2026-01-10T00:00:00.000Z"
  const state = overrides.state ?? OperationalState.Idle
  const reason = overrides.reason ?? (overrides.failed ? "failed" : "admitted")
  const versions: DocumentView["versions"] = Array.from({ length: versionCount }, (_, idx) => ({
    document: overrides.name,
    version: versionCount - idx,
    format: overrides.name.endsWith(".md") ? "markdown" : "text",
    contentHash: `hash-${overrides.name}-${versionCount - idx}`,
    lines: 10,
    bytes: 120,
    coverage: "The whole text of the document.",
    addedAt: idx === 0 ? latestAddedAt : "2026-01-01T00:00:00.000Z",
    status: { state: idx === 0 ? state : OperationalState.Idle, reason: idx === 0 ? reason : "admitted", until: null },
    processing: {
      state: idx === 0 && overrides.failed ? "failed" : "admitted",
      attempts: 1,
      nextAttemptAt: null,
      settledAt: latestAddedAt,
      canRetry: Boolean(idx === 0 && overrides.failed),
      failure: idx === 0 && overrides.failed ? { code: "malformed_output", message: "Could not parse", retryable: true } : null,
    },
    maintenance: null,
    beliefCount: idx === 0 ? (overrides.beliefCount ?? 2) : 1,
    allowedActions: [],
  }))

  return {
    name: overrides.name,
    guidance: overrides.guidance ?? false,
    addedAt: "2026-01-01T00:00:00.000Z",
    allowedActions: [DocumentAction.AddVersion, DocumentAction.SetGuidance],
    versions,
  }
}

describe("documents-utils", () => {
  const docs: DocumentView[] = [
    makeDoc({ name: "upload-rules.md", guidance: true, beliefCount: 5, latestAddedAt: "2026-01-12T00:00:00.000Z", versionCount: 1 }),
    makeDoc({ name: "greeting.txt", guidance: false, beliefCount: 0, latestAddedAt: "2026-01-14T00:00:00.000Z", versionCount: 3 }),
    makeDoc({
      name: "payments/faq.txt",
      guidance: false,
      beliefCount: 0,
      latestAddedAt: "2026-01-13T00:00:00.000Z",
      state: OperationalState.Failed,
      failed: true,
    }),
  ]

  test("counts totals, team guidance, and documents needing attention", () => {
    expect(documentNeedsAttention(docs[0]!)).toBe(false)
    expect(documentNeedsAttention(docs[2]!)).toBe(true)
    expect(documentSummaryCounts(docs)).toEqual({ total: 3, guidance: 1, attention: 1 })
  })

  test("filters by multi-word query, guidance, and attention", () => {
    expect(filterAndSortDocuments(docs, { query: "pay faq", filter: "all", sort: "name" }).map(d => d.name)).toEqual(["payments/faq.txt"])
    expect(filterAndSortDocuments(docs, { query: "", filter: "guidance", sort: "name" }).map(d => d.name)).toEqual(["upload-rules.md"])
    expect(filterAndSortDocuments(docs, { query: "", filter: "attention", sort: "name" }).map(d => d.name)).toEqual(["payments/faq.txt"])
  })

  test("sorts by updated, name, beliefs, and versions", () => {
    expect(filterAndSortDocuments(docs, { query: "", filter: "all", sort: "updated" }).map(d => d.name)).toEqual([
      "greeting.txt",
      "payments/faq.txt",
      "upload-rules.md",
    ])
    expect(filterAndSortDocuments(docs, { query: "", filter: "all", sort: "name" }).map(d => d.name)).toEqual([
      "greeting.txt",
      "payments/faq.txt",
      "upload-rules.md",
    ])
    expect(filterAndSortDocuments(docs, { query: "", filter: "all", sort: "beliefs" }).map(d => d.name)).toEqual([
      "upload-rules.md",
      "greeting.txt",
      "payments/faq.txt",
    ])
    expect(filterAndSortDocuments(docs, { query: "", filter: "all", sort: "versions" }).map(d => d.name)).toEqual([
      "greeting.txt",
      "payments/faq.txt",
      "upload-rules.md",
    ])
  })

  test("derives default comparison pair from newest two versions", () => {
    expect(defaultComparePair(docs[0]!)).toBeNull()
    expect(defaultComparePair(docs[1]!)).toEqual({ from: 2, to: 3 })
  })
})
