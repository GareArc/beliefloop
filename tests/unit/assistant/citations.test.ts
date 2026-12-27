import { describe, expect, test } from "bun:test"
import { type CitedText, createCitationFilter, withoutCitations } from "../../../src/modules/assistant"

const KNOWN = [1, 2, 3, 12]
function filtered(pieces: string[], known = KNOWN): CitedText[] {
  const filter = createCitationFilter(number => known.includes(number))
  return [...pieces.flatMap(piece => filter.push(piece)), ...filter.end()]
}
const textOf = (parts: CitedText[]) => parts.flatMap(part => (part.type === "text" ? [part.text] : [])).join("")
const citedIn = (parts: CitedText[]) => parts.flatMap(part => (part.type === "citation" ? [part.number] : []))
const numbersIn = (text: string) => [...new Set([...text.matchAll(/\[\[cite:(\d+)\]\]/g)].map(([, number]) => Number(number)))]

describe("the citations of an answer", () => {
  test("a number that was handed out is told once, right before the text that has it", () => {
    expect(filtered(["Up to 50 MB [[cite:1]]. ", "The gateway refuses it [[cite:2]] and so [[cite:1]]."])).toEqual([
      { type: "text", text: "Up to 50 MB " },
      { type: "citation", number: 1 },
      { type: "text", text: "[[cite:1]]. " },
      { type: "text", text: "The gateway refuses it " },
      { type: "citation", number: 2 },
      { type: "text", text: "[[cite:2]] and so [[cite:1]]." },
    ])
  })

  test.each([
    ["an invented number is marked in its place", "It holds [[cite:7]].", "It holds [[cite:?]].", []],
    ["also zero and one beyond every number", "a [[cite:0]] b [[cite:99999999999999999999999]]", "a [[cite:?]] b [[cite:?]]", []],
    ["a group keeps what is known and shows that the rest is not", "It holds [[cite:1, 9,2, 8]].", "It holds [[cite:1]][[cite:?]][[cite:2]].", [1, 2]],
    ["a repeated number in a group stands once", "x [[cite:2,2]]", "x [[cite:2]]", [2]],
    ["zeros in front, blanks and capitals name the same record", "x [[Cite: 01 ]]", "x [[cite:1]]", [1]],
    ["what is no number is marked", "[[cite:r1]] [[cite:]] [[cite:1-3]] [[cite:?]]", "[[cite:?]] [[cite:?]] [[cite:?]] [[cite:?]]", []],
    ["a marker inside another one makes no new one", "[[cite:[[cite:9]]1]] [[ci[[cite:1]]te:2]]", "[[cite:[[cite:?]]1]] [[ci[[cite:1]]te:2]]", [1]],
    ["one that is never closed is marked", "It holds [[cite:1", "It holds [[cite:?]]", []],
    ["an open sign takes no words with it", "It begins with `[[cite:` and ends.", "It begins with `[[cite:` and ends.", []],
    ["a long number is no way around", `x [[cite:${"9".repeat(60)}]] [[cite:${"0".repeat(50)}1]]`, "x [[cite:?]] [[cite:1]]", [1]],
    ["a long group is a group", `x [[cite:${Array.from({ length: 30 }, (_, index) => index + 1).join(", ")}]]`, "x [[cite:1]][[cite:2]][[cite:3]][[cite:?]][[cite:12]]", [1, 2, 3, 12]],
    ["an open bracket at the end stays", "see [[ci", "see [[ci", []],
    ["NUL and half a character go", "a\u0000b [[ci\u0000te:1]] \ud83d", "ab [[cite:1]] \ufffd", [1]],
  ] as [string, string, string, number[]][])("%s", (_, written, text, numbers) => {
    const parts = filtered([written])
    expect(textOf(parts)).toBe(text)
    expect(citedIn(parts)).toEqual(numbers)
    expect(textOf(filtered([...written]))).toBe(text)
  })

  test.each([
    ["indices and arrays", "`items[1]`, `matrix[2][3]` and `const a = [1, 2, 12]`"],
    ["a block of code", "```ts\nconst limits = [[1, 2], [3]]\nreturn limits[1]?.[0] ?? rows[12]\n```"],
    ["a quotation with its own numbers", "> \"as shown before [1] [ 2 ] [3, 9]\" [sic]"],
    ["shell tests and patterns", "if [[ -f $1 ]]; then echo [0-9]; fi and /[[:digit:]]/"],
    ["footnotes, tasks and links", "a[^1] - [x] done [text](https://a.example/?q=1) ![s](b)\n[1]: https://a.example"],
    ["nested brackets and Unicode", "[[1]] [[[2]]] 上限は［1］50 MB 😀 [] ["],
  ])("%s pass unchanged, wherever the text is cut", (_, written) => {
    for (const size of [1, 2, 3, 7, written.length]) {
      const pieces = Array.from({ length: Math.ceil(written.length / size) }, (_, index) => written.slice(index * size, (index + 1) * size))
      const parts = filtered(pieces)
      expect(textOf(parts)).toBe(written)
      expect(citedIn(parts)).toEqual([])
    }
  })

  test("text waits only as long as it could still become a citation", () => {
    const filter = createCitationFilter(number => KNOWN.includes(number))
    expect(filter.push("a [")).toEqual([{ type: "text", text: "a " }])
    expect(filter.push("1] b [[ci")).toEqual([{ type: "text", text: "[1] b " }])
    expect(filter.push("ty]] [[cite:")).toEqual([{ type: "text", text: "[[city]] " }])
    const long = "word ".repeat(12)
    expect(filter.push(long)).toEqual([{ type: "text", text: `[[cite:${long}` }])
  })

  test("a character that two pieces share is whole", () => {
    for (const pieces of [["ok \ud83d", "\ude00"], ["ok \ud83d\0", "\ude00"], ["ok \ud83d\0\ude00"]]) expect(textOf(filtered(pieces))).toBe("ok 😀")
  })

  test("without its citations, a text keeps everything else", () => {
    expect(withoutCitations("a[1] = [2, 3] [[cite:1]][[cite:?]]. [[cite:x]] [[x]]")).toBe("a[1] = [2, 3] . [[cite:x]] [[x]]")
    expect(withoutCitations("a [[cite:[[cite:1]]2]] b")).toBe("a  b")
  })

  test("it does not matter where the pieces are cut, and no unknown number ever gets out", () => {
    // A fixed sequence, so that a failure can be repeated.
    let seed = 7
    const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below
    const SIGNS = ["[", "]", "[[", "]]", "cite:", "[[cite:", "(", "1", "2", "9", "0", ",", " ", "\n", "a", "[1]", "[[cite:1]]", "[[cite:9]]", "[[cite:3, 9]]", "[[cite:12]]", "😀"]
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
      expect(numbersIn(text).toSorted(), JSON.stringify(pieces)).toEqual(citedIn(parts).toSorted())
      // Nothing but citations changes, and none of them disappears.
      const marked = (whole: string, markers: RegExp) => whole.replace(markers, "¤").replace(/¤+/g, "¤")
      expect(marked(text, /\[\[cite:(?:\d+|\?)\]\]/g), JSON.stringify(pieces)).toBe(marked(written, /\[\[cite:(?:[^[\]]*\]\]|[\d,\s]*\]?$)/g))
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
