// The statistics of the experiment reports. Pure, so tests can check them.
export const add = (numbers: number[]) => numbers.reduce((sum, value) => sum + value, 0)

export function describe(numbers: number[]) {
  const sorted = numbers.toSorted((a, b) => a - b)
  const { length: n } = sorted
  if (n === 0) return null
  const mean = add(sorted) / n
  const median = (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.ceil((n - 1) / 2)]!) / 2
  const sd = n > 1 ? Math.sqrt(add(sorted.map(value => (value - mean) ** 2)) / (n - 1)) : null
  return { n, mean, median, min: sorted[0]!, max: sorted.at(-1)!, sd, p95: sorted[Math.ceil(0.95 * n) - 1]! }
}

const DRAWS = 4_000
// Resamples whole cases, because repetitions of one case are no independent observations. Seeded, so a report can be repeated.
export function intervalOf(pairs: { scenario: string; own: number; other: number }[]) {
  const byCase = [...Map.groupBy(pairs, ({ scenario }) => scenario).values()].map(own => ({ own: add(own.map(({ own }) => own)), other: add(own.map(({ other }) => other)) }))
  // Mulberry32. Every step stays within 32 bits, because a product beyond the exact integers makes the sequence repeat early.
  let state = 20261227
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
  const ratios = Array.from({ length: DRAWS }, () => {
    const drawn = byCase.map(() => byCase[Math.floor(next() * byCase.length)]!)
    return add(drawn.map(({ own }) => own)) / add(drawn.map(({ other }) => other))
  }).toSorted((a, b) => a - b)
  return { ratio: add(pairs.map(({ own }) => own)) / add(pairs.map(({ other }) => other)), low: ratios[Math.floor(DRAWS * 0.025)]!, high: ratios[Math.floor(DRAWS * 0.975)]! }
}

// ---- Where a gain comes from

export type CaseCount = { scenario: string; family: string; expectations: number; pass: number }
// The same passes weighted three ways. A case with many expectations dominates the first, a case with variations the second.
export function weigh(cases: CaseCount[]) {
  const rate = (own: CaseCount[]) => add(own.map(({ pass }) => pass)) / add(own.map(({ expectations }) => expectations))
  const average = (numbers: number[]) => add(numbers) / numbers.length
  const families = [...Map.groupBy(cases, ({ family }) => family).values()]
  return {
    pass: add(cases.map(({ pass }) => pass)), expectations: add(cases.map(({ expectations }) => expectations)), scenarios: cases.length, families: families.length,
    byExpectation: rate(cases), byScenario: average(cases.map(entry => rate([entry]))), byFamily: average(families.map(own => average(own.map(entry => rate([entry]))))),
  }
}
export const leaveOneOut = (own: CaseCount[], other: CaseCount[]) =>
  [...new Set(other.map(({ family }) => family))].map(left => {
    const without = (cases: CaseCount[]) => weigh(cases.filter(({ family }) => family !== left))
    return { family: left, own: without(own), other: without(other) }
  })
