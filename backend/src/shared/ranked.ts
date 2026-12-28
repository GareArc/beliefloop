import type { Timestamp } from "@beliefloop/contracts"

// How the records of several owners come together in one list. Each owner finds its own records and returns the first ones
// in the order below. Whoever asked merges them, so the order has to be the same everywhere, in SQL too.

export const RankOrder = { Relevance: "relevance", Newest: "newest", Oldest: "oldest", Title: "title" } as const
export type RankOrder = (typeof RankOrder)[keyof typeof RankOrder]

// The lower comes first. `near` was found without the words, and the place in that other search is added to it.
export const Tier = { Exact: 0, Title: 1, Text: 2, Near: 3 } as const

export type RankedQuery = {
  // Every word of it occurs in the title or in the other searched text, in any case. Without it everything matches.
  text?: string
  // The ID of one record that matches whatever its words are.
  exact?: string | null
  // Looks at titles only, and the last word has to begin a word there. Titles that begin with the text come first.
  isTyped?: boolean
  order: RankOrder
  limit: number
}
// `title` is what the title is compared by. It is empty unless the order needs it. `at` is null without a time.
export type Ranked = { id: string; tier: number; at: Timestamp | null; title: string }
// `total` counts all that match, and it is of the same moment as the rows.
export type RankedRows = { rows: Ranked[]; total: number }

export const wordsOf = (text = ""): string[] => text.split(/\s+/).filter(word => word !== "")

const compareText = (one: string, other: string) => Buffer.compare(Buffer.from(one), Buffer.from(other))
// What has no time comes last in both directions.
const compareTime = (one: Timestamp | null, other: Timestamp | null, isNewestFirst: boolean) =>
  one === other ? 0 : one === null ? 1 : other === null ? -1 : one > other === isNewestFirst ? -1 : 1

// The key breaks every tie, by its bytes, so that pages neither repeat nor lose a record.
export function compareRanked(order: RankOrder) {
  return (one: Ranked & { key: string }, other: Ranked & { key: string }): number => {
    const byKey = () => compareText(one.key, other.key)
    if (order === RankOrder.Title) return compareText(one.title, other.title) || byKey()
    if (order === RankOrder.Oldest) return compareTime(one.at, other.at, false) || byKey()
    return (order === RankOrder.Relevance ? one.tier - other.tier : 0) || compareTime(one.at, other.at, true) || byKey()
  }
}

// These scripts write no space between two words, so any of their characters can begin one.
export const UNSPACED = "\u3040-\u30ff\u3400-\u9fff"
const isUnspaced = new RegExp(`[${UNSPACED}]`)
const isInWord = /[\p{L}\p{N}]/u

export function hasWordStart(title: string, start: string): boolean {
  for (let at = title.indexOf(start); at >= 0; at = title.indexOf(start, at + 1)) {
    const before = title.slice(0, at).at(-1)
    if (before === undefined || !isInWord.test(before) || isUnspaced.test(before) || isUnspaced.test(start[0]!)) return true
  }
  return false
}

// The same search over records that are in memory already. `texts` is what is searched beside the title.
export function rankInMemory<T extends { id: string; at: Timestamp | null; title: string; texts: string[] }>(records: T[], { text, exact = null, isTyped = false, order, limit }: RankedQuery, keyOf: (id: string) => string): RankedRows {
  const words = wordsOf(text).map(word => word.toLowerCase())
  const typed = text?.trim().toLowerCase() ?? ""
  const found = records.flatMap(({ id, at, title: shown, texts }) => {
    const title = shown.toLowerCase()
    const row = (tier: number) => [{ id, at, tier, title, key: keyOf(id) }]
    const inTitle = words.every(word => title.includes(word))
    if (isTyped) return inTitle && hasWordStart(title, words.at(-1) ?? "") ? row(title.startsWith(typed) ? Tier.Exact : Tier.Title) : []
    if (words.length === 0) return row(Tier.Title)
    if (id === exact) return row(Tier.Exact)
    if (inTitle) return row(Tier.Title)
    const searched = [title, ...texts.map(each => each.toLowerCase())]
    return words.every(word => searched.some(each => each.includes(word))) ? row(Tier.Text) : []
  })
  return { rows: found.toSorted(compareRanked(order)).slice(0, limit).map(({ id, tier, at, title }) => ({ id, tier, at, title: order === RankOrder.Title ? title : "" })), total: found.length }
}
