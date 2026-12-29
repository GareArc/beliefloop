import { Classification, ReviewDelivery } from "@beliefloop/contracts"
import { FindingSort, FindingStatus } from "@beliefloop/contracts/http"
import { describe, expect, test } from "vitest"
import { countActiveFilterDimensions, DEFAULT_FINDINGS_FILTERS, toApiFindingFilters, toUtcRangeEnd, toUtcRangeStart } from "@/features/findings/finding-filters"

describe("finding filters", () => {
  test("converts YYYY-MM-DD strings into UTC start/end timestamps and rejects invalid inputs", () => {
    expect(toUtcRangeStart("")).toBeUndefined()
    expect(toUtcRangeEnd("")).toBeUndefined()
    expect(toUtcRangeStart("not-a-date")).toBeUndefined()
    expect(toUtcRangeEnd("2026-99-99")).toBeUndefined()
    expect(toUtcRangeStart("2026-12-20")).toBe("2026-12-20T00:00:00.000Z")
    expect(toUtcRangeEnd("2026-12-20")).toBe("2026-12-20T23:59:59.999Z")
  })

  test("builds inbox query restricted to priority delivery and allowed inbox fields", () => {
    const query = toApiFindingFilters(
      {
        ...DEFAULT_FINDINGS_FILTERS,
        text: "  timeout  ",
        delivery: ReviewDelivery.Board,
        classification: Classification.Difference,
        status: FindingStatus.Open,
        unread: true,
        topic: "topic-auth",
        untagged: true,
        participant: "alex",
        fromDate: "2026-12-01",
        toDate: "2026-12-20",
      },
      "inbox",
    )

    expect(query).toEqual({
      delivery: ReviewDelivery.Notify,
      unread: true,
      topic: "topic-auth",
      text: "timeout",
    })
  })

  test("builds all-findings query with trimmed text, optional fields omitted, and UTC bounds", () => {
    expect(toApiFindingFilters(DEFAULT_FINDINGS_FILTERS, "all")).toEqual({})

    const query = toApiFindingFilters(
      {
        text: "  retry policy ",
        delivery: ReviewDelivery.Board,
        classification: Classification.OpenQuestion,
        status: FindingStatus.Resolved,
        unread: false,
        topic: "topic-api",
        untagged: true,
        participant: "robin",
        fromDate: "2026-12-01",
        toDate: "2026-12-15",
        sort: FindingSort.Oldest,
      },
      "all",
    )

    expect(query).toEqual({
      text: "retry policy",
      delivery: ReviewDelivery.Board,
      classification: Classification.OpenQuestion,
      status: FindingStatus.Resolved,
      unread: false,
      topic: "topic-api",
      untagged: true,
      participant: "robin",
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-15T23:59:59.999Z",
    })
  })

  test("counts active filter dimensions accurately without double-counting date ranges or counting text/sort/topic", () => {
    expect(countActiveFilterDimensions(DEFAULT_FINDINGS_FILTERS)).toBe(0)
    expect(
      countActiveFilterDimensions({
        ...DEFAULT_FINDINGS_FILTERS,
        text: "query",
        topic: "topic-1",
        sort: FindingSort.LastResolved,
      }),
    ).toBe(0)

    expect(
      countActiveFilterDimensions({
        ...DEFAULT_FINDINGS_FILTERS,
        unread: false,
        fromDate: "2026-12-01",
        toDate: "2026-12-10",
      }),
    ).toBe(2)

    expect(
      countActiveFilterDimensions({
        text: "",
        delivery: ReviewDelivery.Notify,
        classification: Classification.Difference,
        status: FindingStatus.Open,
        unread: true,
        untagged: true,
        participant: "alex",
        fromDate: "2026-12-01",
        toDate: "",
        sort: FindingSort.Newest,
      }),
    ).toBe(7)
  })
})
