import { beliefKey, type BeliefRef } from "@beliefloop/contracts"

// Reciprocal rank fusion. Raw scores of different channels are not comparable, so only ranks count.
export const RRF_K = 60

export type Ranked = { ref: BeliefRef; rank: number }
export type Fused = { ref: BeliefRef; score: number; ranks: (number | null)[] }

// Ranks 1, 2, 3… in list order.
export const inOrder = (refs: BeliefRef[]): Ranked[] => refs.map((ref, index) => ({ ref, rank: index + 1 }))

// Merges duplicate exact references and keeps the rank that each list gave. Ties go to the better best rank, then to
// the earlier list and position, so the order never depends on a hash or a clock.
export function fuseRanks(lists: Ranked[][]): Fused[] {
  const merged = new Map<string, Fused & { first: number }>()
  lists.forEach((list, listIndex) => {
    list.forEach(({ ref, rank }, position) => {
      const key = beliefKey(ref)
      const entry = merged.get(key) ?? { ref, score: 0, ranks: lists.map(() => null), first: listIndex * 1_000_000 + position }
      // A list that repeats a reference keeps its first rank.
      if (entry.ranks[listIndex] !== null) return
      entry.ranks[listIndex] = rank
      entry.score += 1 / (RRF_K + rank)
      merged.set(key, entry)
    })
  })
  const best = (entry: Fused) => Math.min(...entry.ranks.map(rank => rank ?? Infinity))
  return [...merged.values()]
    .sort((a, b) => b.score - a.score || best(a) - best(b) || a.first - b.first)
    .map(({ ref, score, ranks }) => ({ ref, score, ranks }))
}
