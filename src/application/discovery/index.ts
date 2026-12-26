import { OperationError, OperationErrorCode } from "../../../contracts"
import {
  CoverageReason,
  CoverageState,
  type DISCOVERY_OPERATIONS,
  type DiscoveryHit,
  EntityKind,
  type Handlers,
  type KindCoverage,
  SearchMethod,
} from "../../../contracts/http"
import type { Log } from "../../shared/log"
import { compareRanked, type Ranked, RankOrder, Tier, wordsOf } from "../../shared/ranked"
import { createFinders, excerptOf, type Filters, type FinderPorts, type Found, KNOWN_FILTERS } from "./finders"
import { createMeaning, type Meaning, type MeaningPorts, NEAREST } from "./meaning"
import { createRelated, type RelatedPorts } from "./related"

export type DiscoveryPorts = FinderPorts & RelatedPorts & { memory: MeaningPorts; log: Log }

const KINDS = Object.values(EntityKind)
const kindsOf = (list: string | undefined) => new Set(list === undefined ? KINDS : (list.split(",") as EntityKind[]))

const notSearched = (kind: EntityKind, reason: CoverageReason): KindCoverage => ({ kind, state: CoverageState.NotSearched, methods: [], reason })

// The ID that `q` can be, if it is one of this kind: as it is, or as the key of a reference. A Belief is found as it is
// now, whichever revision was named.
function exactOf(text: string, kind: EntityKind): string {
  const id = text.startsWith(`${kind}:`) ? text.slice(kind.length + 1) : text
  return kind === EntityKind.Belief ? id.replace(/@\d+$/, "") : id
}

// The records are out of reach, took too long or hold what cannot be read, such as a capture whose bytes are no text. The
// question was checked before, so `invalid_input` is not about it. Everything else is a mistake that must not look like that.
const OUTAGES: readonly OperationErrorCode[] = [OperationErrorCode.Unavailable, OperationErrorCode.Timeout, OperationErrorCode.Misconfigured, OperationErrorCode.InvalidInput]
const isOutage = (error: unknown): error is OperationError => error instanceof OperationError && OUTAGES.includes(error.code)

type Searched = { kind: EntityKind; found: Found | null; coverage: KindCoverage }
type Row = Ranked & { kind: EntityKind; key: string }

// The search over everything that a member may open (#120). It only reads, and it keeps nothing of what was asked. Every
// record comes from its owner, which knows no private review.
export function createDiscoveryHandlers(ports: DiscoveryPorts): Handlers<typeof DISCOVERY_OPERATIONS> {
  const finders = createFinders(ports)
  const nearest = createMeaning(ports.memory)
  const { log } = ports

  return {
    async discover({ query: { q, kinds, sort, limit, offset, ...filters }, viewerId }) {
      const text = q?.trim()
      const words = wordsOf(text)
      const asked = kindsOf(kinds)
      const order = sort === RankOrder.Relevance && !text ? RankOrder.Newest : sort
      const given = Object.entries(filters).flatMap(([name, value]) => (value === undefined ? [] : [name as keyof Filters]))

      async function search(kind: EntityKind): Promise<Searched> {
        if (given.some(filter => !KNOWN_FILTERS[kind][filter])) return { kind, found: null, coverage: notSearched(kind, CoverageReason.FilterExcludes) }
        const meaning: Meaning | null = kind === EntityKind.Belief && text ? await nearest(text, { includeRetired: filters.state !== "active" }) : null
        const near = meaning && meaning.ids.length > 0 ? { ids: meaning.ids, limit: NEAREST } : undefined
        try {
          const found = await finders[kind]({ text, exact: text ? exactOf(text, kind) : null, order, limit: offset + limit, near }, filters, viewerId)
          if (!asked.has(kind)) return { kind, found, coverage: notSearched(kind, CoverageReason.NotAsked) }
          const reason = meaning?.reason ?? null
          const methods = meaning && reason !== CoverageReason.MeaningUnavailable ? [SearchMethod.Words, SearchMethod.Meaning] : [SearchMethod.Words]
          return { kind, found, coverage: { kind, state: reason ? CoverageState.Degraded : CoverageState.Complete, methods, reason } }
        } catch (error) {
          if (!isOutage(error)) throw error
          log("discovery_kind_not_searched", { kind, code: error.code })
          return { kind, found: null, coverage: notSearched(kind, CoverageReason.Unavailable) }
        }
      }

      const searched = await Promise.all(KINDS.map(search))
      const shown = searched.filter(({ kind }) => asked.has(kind))
      // Each kind is in its order already, so between two records of one kind nothing has to be decided here.
      const page = shown
        .flatMap(({ kind, found }) => found?.rows.map((row): Row => ({ ...row, kind, key: kind })) ?? [])
        .toSorted(compareRanked(order))
        .slice(offset, offset + limit)
      const records = new Map(
        await Promise.all(
          shown.map(async ({ kind, found }) => {
            const ids = page.filter(row => row.kind === kind).map(({ id }) => id)
            return [kind, found && ids.length > 0 ? await found.show(ids, words) : new Map()] as const
          }),
        ),
      )
      const items = page.flatMap(({ kind, id, tier, at }): DiscoveryHit[] => {
        const record = records.get(kind)!.get(id)
        if (!record) return []
        const { entity, status, lines } = record
        const matched = tier >= Tier.Near ? "meaning" : text ? "words" : "filter"
        const excerpt = tier === Tier.Text ? excerptOf(lines, words) : tier === Tier.Exact && id !== entity.title ? id : null
        return [{ entity, excerpt, matched, at, status }]
      })
      return {
        items,
        total: shown.reduce((sum, { found }) => sum + (found?.total ?? 0), 0),
        limit,
        offset,
        counts: Object.fromEntries(searched.map(({ kind, found }) => [kind, found?.total ?? null])) as Record<EntityKind, number | null>,
        coverage: searched.map(({ coverage }) => coverage),
      }
    },

    // The first of every kind come before the second of any, so that many Beliefs do not hide the one Topic. A kind that
    // cannot be read fails the answer, which has no place to say so.
    async suggest({ query: { q, kinds, limit }, viewerId }) {
      const asked = kindsOf(kinds)
      const suggested = await Promise.all(
        KINDS.filter(kind => asked.has(kind)).map(async (kind): Promise<{ tier: number; place: number; entity: DiscoveryHit["entity"] }[]> => {
          const { rows, show } = await finders[kind]({ text: q.trim(), isTyped: true, order: RankOrder.Relevance, limit }, kind === EntityKind.Belief ? { state: "active" } : {}, viewerId)
          const records = rows.length > 0 ? await show(rows.map(({ id }) => id), []) : new Map()
          return rows.flatMap(({ id, tier }, place) => (records.has(id) ? [{ tier, place, entity: records.get(id)!.entity }] : []))
        }),
      )
      const best = suggested.flat().toSorted((one, other) => one.tier - other.tier || one.place - other.place)
      return { q, suggestions: best.slice(0, limit).map(({ entity }) => entity) }
    },

    listRelated: createRelated(ports),
  }
}
