import { describe, expect, test } from "bun:test"
import { type CitedText, createCitationFilter } from "../../../src/modules/assistant"

const KNOWN = [1, 2, 3, 12]
function filtered(pieces: string[], known = KNOWN): CitedText[] {
  const filter = createCitationFilter(number => known.includes(number))
  return [...pieces.flatMap(piece => filter.push(piece)), ...filter.end()]
}
const textOf = (parts: CitedText[]) => parts.flatMap(part => (part.type === "text" ? [part.text] : [])).join("")
const citedIn = (parts: CitedText[]) => parts.flatMap(part => (part.type === "citation" ? [part.number] : []))
const numbersIn = (text: string) => [...new Set([...text.matchAll(/\[(\d+)\]/g)].map(([, number]) => Number(number)))]

describe("the citations of an answer", () => {
  test("a number that was handed out is told once, right before the text that has it", () => {
    expect(filtered(["Up to 50 MB [1]. ", "The gateway refuses it [2] and so [1]."])).toEqual([
      { type: "text", text: "Up to 50 MB" },
      { type: "citation", number: 1 },
      { type: "text", text: " [1]." },
      { type: "text", text: " The gateway refuses it" },
      { type: "citation", number: 2 },
      { type: "text", text: " [2] and so [1]." },
    ])
  })

  test.each([
    ["an invented number is taken out", "It holds [7].", "It holds.", []],
    ["also zero and one beyond every number", "a [0] b [99999999999999999999999]", "a b", []],
    ["a group keeps what is known", "It holds [1, 9,2].", "It holds [1][2].", [1, 2]],
    ["a repeated number in a group stands once", "x [2,2]", "x [2]", [2]],
    ["zeros in front name the same record", "x [01]", "x [1]", [1]],
    ["blanks and line breaks inside the brackets", "x [ 1\n]", "x [1]", [1]],
    ["what an invented number hides is checked again", "x [[9]1] y [[9]8]", "x [1] y", [1]],
    ["other brackets stay", "a[i] [x] [1-3] [TODO 1] []", "a[i] [x] [1-3] [TODO 1] []", []],
    ["a citation leads nowhere else", "x [1](https://a.example) [1]: https://a.example", "x [1] (https://a.example) [1] : https://a.example", [1]],
    ["no other link and no image either", "[x](y) ![s](https://a.example/?q=1) [9](z)", "[x] (y) ![s] (https://a.example/?q=1)(z)", []],
    ["an open bracket at the end stays", "see [1", "see [1", []],
    ["NUL and half a character go", "a\u0000b [\u00001] \ud83d", "ab [1] \ufffd", [1]],
  ] as [string, string, string, number[]][])("%s", (_, written, text, numbers) => {
    const parts = filtered([written])
    expect(textOf(parts)).toBe(text)
    expect(citedIn(parts)).toEqual(numbers)
  })

  test("a character that two pieces share is whole", () => {
    expect(textOf(filtered(["ok \ud83d", "\ude00"]))).toBe("ok 😀")
  })

  test("it does not matter where the pieces are cut, and no unknown number ever gets out", () => {
    // A fixed sequence, so that a failure can be repeated.
    let seed = 7
    const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below
    const SIGNS = ["[", "]", "[", "]", "(", ":", "1", "2", "9", "0", ",", " ", "\n", "a", ".", "[1]", "[9]", " [3, 9]", "[12]", "😀"]
    for (let run = 0; run < 3000; run++) {
      const written = Array.from({ length: 1 + next(14) }, () => SIGNS[next(SIGNS.length)]).join("")
      const pieces: string[] = []
      for (let at = 0; at < written.length; ) {
        const size = 1 + next(4)
        pieces.push(written.slice(at, at + size))
        at += size
      }
      const parts = filtered(pieces)
      const text = textOf(parts)
      expect(text, JSON.stringify(pieces)).toBe(textOf(filtered([written])))
      expect(text, JSON.stringify(pieces)).not.toMatch(/\][(:]/)
      expect(numbersIn(text).toSorted(), JSON.stringify(pieces)).toEqual(citedIn(parts).toSorted())
      const told = new Set<number>()
      let before = ""
      for (const part of parts) {
        if (part.type === "citation") told.add(part.number)
        else before += part.text
        for (const number of numbersIn(before)) expect(told).toContain(number)
      }
      for (const number of told) expect(KNOWN).toContain(number)
    }
  })
})
