import { expect, test } from "bun:test"
import { compareTexts, type TextComparison } from "../../../src/modules/sources/comparison"

const shown = ({ hunks }: TextComparison) => hunks.map(({ lines }) => lines.map(({ change, from, to, text }) => `${{ same: " ", added: "+", removed: "-" }[change]}${from ?? "."}:${to ?? "."} ${text}`))
const whole = 1_000

// The length of the longest common subsequence, in the slow and obvious way.
function common(a: string[], b: string[]): number {
  const rows = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  a.forEach((one, i) => b.forEach((other, j) => void (rows[i + 1]![j + 1] = one === other ? rows[i]![j]! + 1 : Math.max(rows[i]![j + 1]!, rows[i + 1]![j]!))))
  return rows[a.length]![b.length]!
}

test("a changed line stands between the lines around it, with the numbers that evidence uses", () => {
  const before = "# Rules\n\nLimit 50 MB\nAsk Alex\nEnd\n"
  expect(shown(compareTexts(before, before.replace("50", "100"), 1))).toEqual([[" 2:2 ", "-3:. Limit 50 MB", "+.:3 Limit 100 MB", " 4:4 Ask Alex"]])
  expect(compareTexts(before, before.replace("50", "100"), 0)).toMatchObject({ added: 1, removed: 1, isMinimal: true, isComplete: true })
})

test("changes that stand close together share a hunk, and others do not", () => {
  const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`)
  const other = lines.map((line, index) => ([1, 5, 11].includes(index) ? `${line}!` : line))
  expect(compareTexts(lines.join("\n"), other.join("\n"), 1).hunks.map(({ lines }) => lines.length)).toEqual([4, 4, 3])
  expect(compareTexts(lines.join("\n"), other.join("\n"), 2).hunks).toHaveLength(2)
})

test("identical texts have no hunk, and texts that differ only in the last line feed have the same lines", () => {
  for (const [before, after] of [["a\nb\n", "a\nb\n"], ["a\nb", "a\nb\n"]] as const) expect(compareTexts(before, after, 3)).toEqual({ added: 0, removed: 0, hunks: [], isMinimal: true, isComplete: true })
  // A carriage return belongs to its line.
  expect(compareTexts("a\r\n", "a\n", 3)).toMatchObject({ added: 1, removed: 1 })
})

test("any comparison rebuilds both texts exactly and is the smallest one", () => {
  let seed = 7
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below
  for (let round = 0; round < 500; round++) {
    const [before, after] = [0, 0].map(() => Array.from({ length: next(12) }, () => "abc"[next(3)]!)) as [string[], string[]]
    const [old, fresh] = [before, after].map(lines => lines.map(line => `${line}\n`).join("")) as [string, string]
    const { added, removed, hunks, isMinimal } = compareTexts(old, fresh, whole)
    const lines = hunks.flatMap(hunk => hunk.lines)
    const least = common(before, after)
    expect([added, removed, isMinimal]).toEqual([after.length - least, before.length - least, true])
    if (added + removed === 0) continue
    expect(lines.filter(({ from }) => from !== null).map(({ from, text }) => [from, text])).toEqual(before.map((text, index) => [index + 1, text]))
    expect(lines.filter(({ to }) => to !== null).map(({ to, text }) => [to, text])).toEqual(after.map((text, index) => [index + 1, text]))
  }
})

test("the largest documents that differ in every line answer in bounded time, say so and count everything", () => {
  const [before, after] = ["a", "b"].map(letter => Array.from({ length: 60_000 }, (_, index) => `${letter}${index % 100}`).join("\n")) as [string, string]
  const started = performance.now()
  const { added, removed, hunks, isMinimal, isComplete } = compareTexts(before, after, 3)
  expect(performance.now() - started).toBeLessThan(2_000)
  expect({ added, removed, isMinimal, isComplete }).toEqual({ added: 60_000, removed: 60_000, isMinimal: false, isComplete: false })
  expect(hunks.flatMap(({ lines }) => lines).length).toBeLessThanOrEqual(5_000)
})
