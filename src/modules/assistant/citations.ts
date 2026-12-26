export type CitedText = { type: "citation"; number: number } | { type: "text"; text: string }

// One or more numbers in brackets, as `[1]` or `[1, 2]`, with the blanks before them.
const GROUP = /([ \t]*)\[([\s,]*\d[\d\s,]*)\]/
// What a later piece could still make such a group of.
const OPEN = /[ \t]*(?:\[[\d\s,[]*)?$/

// Only a number that the server handed out leaves this as a citation. It is told once, before the first text that has it.
// Any other number in brackets is taken out of the text, with its brackets. Left in, a reader would look for the record
// behind it, and the text says enough without it.
// What follows a bracket cannot turn it into a link or an image. Words in a source could make the model write an address, and
// a reader who follows a citation, or whose client loads an image, would leave the product.
// Text that could still become a group waits for the next piece, so it does not matter where the model cuts its pieces.
export function createCitationFilter(isKnown: (number: number) => boolean) {
  const told = new Set<number>()
  let waiting = ""
  let half = ""
  let isAfterBracket = false

  const withoutLinks = (text: string) => {
    const apart = (isAfterBracket ? "]" : "").concat(text).replaceAll(/\](?=[(:])/g, "] ").slice(isAfterBracket ? 1 : 0)
    isAfterBracket = text.endsWith("]")
    return apart
  }

  function take(isLast: boolean): CitedText[] {
    const parts: CitedText[] = []
    let text = ""
    const flush = () => {
      if (text !== "") parts.push({ type: "text", text: withoutLinks(text) })
      text = ""
    }
    for (let match = GROUP.exec(waiting); match; match = GROUP.exec(waiting)) {
      const [whole, blanks = "", inside = ""] = match
      const known = [...new Set((inside.match(/\d+/g) ?? []).map(Number))].filter(isKnown)
      const [before, after] = [waiting.slice(0, match.index), waiting.slice(match.index + whole.length)]
      if (known.length === 0) {
        // What stood around it can be a group of its own now, so it is looked at again.
        waiting = before + after
        continue
      }
      text += before
      for (const number of known.filter(number => !told.has(number))) {
        flush()
        told.add(number)
        parts.push({ type: "citation", number })
      }
      text += blanks + known.map(number => `[${number}]`).join("")
      waiting = after
    }
    const kept = isLast ? waiting.length : waiting.search(OPEN)
    text += waiting.slice(0, kept)
    waiting = waiting.slice(kept)
    flush()
    return parts
  }

  return {
    // The database refuses NUL and half a surrogate pair, whose other half comes with the next piece.
    push(piece: string): CitedText[] {
      const text = half + piece
      half = /[\ud800-\udbff]$/.exec(text)?.[0] ?? ""
      waiting += text.slice(0, text.length - half.length).replaceAll("\u0000", "").toWellFormed()
      return take(false)
    },
    end(): CitedText[] {
      waiting += half.toWellFormed()
      half = ""
      return take(true)
    },
  }
}
