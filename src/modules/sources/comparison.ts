import { linesOf } from "../ingestion"

export type LineChange = "same" | "added" | "removed"
// `from` and `to` are the numbers that evidence gives the line in each text. The one that does not have it is null.
export type ComparedLine = { change: LineChange; from: number | null; to: number | null; text: string }
export type TextComparison = {
  // All of them, whatever `hunks` leaves out.
  added: number
  removed: number
  // The changes in order, each with the lines around it.
  hunks: { lines: ComparedLine[] }[]
  // False if the search for the smallest comparison was given up and one block replaces another.
  isMinimal: boolean
  // False if hunks were cut off.
  isComplete: boolean
}

// The search takes time and memory with the square of the changed lines, so it ends here. A document that changed more is
// a new text to a reader anyway.
const MAX_CHANGES = 1_000
const MAX_SHOWN_LINES = 5_000

// Finds the smallest set of removed and added lines (Myers, "An O(ND) Difference Algorithm"). Null if it is larger than
// `limit`. Gives for each line whether it stays, for both sides.
function smallestChange(before: string[], after: string[], limit: number): LineChange[] | null {
  const [n, m] = [before.length, after.length]
  const most = Math.min(n + m, limit)
  // For each diagonal the furthest line of `before` that so many changes reach. One copy per round, to walk back.
  const rounds: Int32Array[] = []
  let furthest = new Int32Array(2 * most + 3)
  const at = (diagonal: number) => diagonal + most + 1
  const goesDown = (reached: Int32Array, d: number, k: number) => k === -d || (k !== d && reached[at(k - 1)]! < reached[at(k + 1)]!)
  for (let d = 0; d <= most; d++) {
    rounds.push(furthest)
    furthest = furthest.slice()
    for (let k = -d; k <= d; k += 2) {
      let x = goesDown(rounds[d]!, d, k) ? rounds[d]![at(k + 1)]! : rounds[d]![at(k - 1)]! + 1
      while (x < n && x - k < m && before[x] === after[x - k]) x++
      furthest[at(k)] = x
      if (x < n || x - k < m) continue
      return walkBack(rounds, d, n, m)
    }
  }
  return null

  function walkBack(rounds: Int32Array[], changes: number, n: number, m: number): LineChange[] {
    const steps: LineChange[] = []
    let [x, y] = [n, m]
    for (let d = changes; d > 0; d--) {
      const reached = rounds[d]!
      const down = goesDown(reached, d, x - y)
      const [startX, startY] = down ? [reached[at(x - y + 1)]!, reached[at(x - y + 1)]! - (x - y + 1)] : [reached[at(x - y - 1)]!, reached[at(x - y - 1)]! - (x - y - 1)]
      const steady = x - (down ? startX : startX + 1)
      for (let i = 0; i < steady; i++) steps.push("same")
      steps.push(down ? "added" : "removed")
      ;[x, y] = [startX, startY]
    }
    for (; x > 0; x--) steps.push("same")
    return steps.reverse()
  }
}

// Compares two texts line by line. It follows from the texts alone. `context` lines stay around each change.
export function compareTexts(before: string, after: string, context: number, { maxChanges = MAX_CHANGES, maxLines = MAX_SHOWN_LINES } = {}): TextComparison {
  const [old, next] = [linesOf(before), linesOf(after)]
  let start = 0
  while (start < old.length && start < next.length && old[start] === next[start]) start++
  let end = 0
  while (end < old.length - start && end < next.length - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++
  const [oldMiddle, nextMiddle] = [old.slice(start, old.length - end), next.slice(start, next.length - end)]
  const found = smallestChange(oldMiddle, nextMiddle, maxChanges)
  const middle = found ?? [...oldMiddle.map((): LineChange => "removed"), ...nextMiddle.map((): LineChange => "added")]
  const changes: LineChange[] = [...new Array<LineChange>(start).fill("same"), ...middle, ...new Array<LineChange>(end).fill("same")]

  let [from, to] = [0, 0]
  const lines = changes.map((change): ComparedLine => {
    if (change === "added") return { change, from: null, to: ++to, text: next[to - 1]! }
    from++
    return change === "removed" ? { change, from, to: null, text: old[from - 1]! } : { change, from, to: ++to, text: old[from - 1]! }
  })

  const hunks: TextComparison["hunks"] = []
  const changed = lines.flatMap(({ change }, index) => (change === "same" ? [] : [index]))
  let [shownTo, shown, isComplete] = [0, 0, true]
  for (const index of changed) {
    const first = Math.max(shownTo, index - context)
    const last = Math.min(lines.length, index + context + 1)
    if (shown + last - first > maxLines) {
      isComplete = false
      break
    }
    if (hunks.length === 0 || first > shownTo) hunks.push({ lines: [] })
    hunks.at(-1)!.lines.push(...lines.slice(first, last))
    shown += last - first
    shownTo = last
  }
  const countOf = (which: LineChange) => middle.filter(change => change === which).length
  return { added: countOf("added"), removed: countOf("removed"), hunks, isMinimal: found !== null, isComplete }
}
