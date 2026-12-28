export type CitedText = { type: "citation"; number: number } | { type: "text"; text: string }

// The model cites with a sign that no code, list or quotation contains by chance: `[[cite:1]]`, or `[[cite:1,2]]`.
const MARKER = /\[\[cite:([\d,\s]*|[^[\]]{0,40})\]\]/i
// What a later piece could still make such a marker of.
const OPEN = /\[(?:\[(?:c(?:i(?:t(?:e(?::(?:[\d,\s]*|[^[\]]{0,40})\]?)?)?)?)?)?)?$/i
const NUMBERS = /^\s*\d+(?:\s*,\s*\d+)*\s*$/
// Stands where the model cited something that the server did not hand out. The reader sees that there is no evidence.
const UNVERIFIED = "[[cite:?]]"
const DELIVERED = /\[\[cite:(?:\d+|\?)\]\]/g

// Until none is left, because taking one out can bring the parts of another one together.
export function withoutCitations(text: string): string {
  const plain = text.replace(DELIVERED, "")
  return plain === text ? text : withoutCitations(plain)
}

// Only a number that the server handed out leaves this as a citation. It is told once, before the first text that has it. Any
// other marker becomes UNVERIFIED in its place, and all other text passes as the model wrote it, also numbers in brackets.
// Text that could still become a marker waits for the next piece, so it does not matter where the model cuts its pieces.
export function createCitationFilter(isKnown: (number: number) => boolean) {
  const told = new Set<number>()
  let waiting = ""
  let half = ""

  function take(isLast: boolean): CitedText[] {
    const parts: CitedText[] = []
    let text = ""
    const flush = () => {
      if (text !== "") parts.push({ type: "text", text })
      text = ""
    }
    for (let match = MARKER.exec(waiting); match; match = MARKER.exec(waiting)) {
      const [whole, inside = ""] = match
      const numbers = NUMBERS.test(inside) ? inside.split(",").map(Number) : []
      text += waiting.slice(0, match.index)
      for (const number of numbers.filter(isKnown)) {
        if (told.has(number)) continue
        flush()
        told.add(number)
        parts.push({ type: "citation", number })
      }
      const markers = numbers.map(number => (isKnown(number) ? `[[cite:${number}]]` : UNVERIFIED))
      text += markers.length === 0 ? UNVERIFIED : [...new Set(markers)].join("")
      waiting = waiting.slice(match.index + whole.length)
    }
    const open = waiting.search(OPEN)
    const kept = open === -1 ? waiting.length : open
    text += waiting.slice(0, kept)
    waiting = waiting.slice(kept)
    if (isLast) {
      // Numbers that were never closed name nothing for certain. Anything else there is text.
      text += /^\[\[cite:[\d,\s]*\]?$/i.test(waiting) ? UNVERIFIED : waiting
      waiting = ""
    }
    flush()
    return parts
  }

  return {
    // The database refuses NUL and half a surrogate pair, whose other half comes with the next piece.
    push(piece: string): CitedText[] {
      const text = half + piece.replaceAll("\u0000", "")
      half = /[\ud800-\udbff]$/.exec(text)?.[0] ?? ""
      waiting += text.slice(0, text.length - half.length).toWellFormed()
      return take(false)
    },
    end(): CitedText[] {
      waiting += half.toWellFormed()
      half = ""
      return take(true)
    },
  }
}
