import { expect, test } from "bun:test"
import { DOCUMENTS } from "../../../evals/development/scenario"
import { OperationErrorCode } from "@beliefloop/contracts"
import { type DocumentInput, SUPPORTED_DOCUMENTS } from "../../../src/modules/sources"
import { previewDocument } from "../../../src/modules/sources/documents"

const bytes = (text: string) => new TextEncoder().encode(text)
const { rule } = DOCUMENTS

test("a preview shows exactly the text that would be captured, however it arrives", async () => {
  const uploaded = await previewDocument({ name: rule.name, content: bytes(rule.text) })
  expect(uploaded).toMatchObject({ format: "markdown", mediaType: "text/markdown", text: rule.text, lines: 4, bytes: bytes(rule.text).length, omissions: [] })
  expect(uploaded.coverage).toBe("The whole text of the document.")
  expect(await previewDocument({ name: rule.name, content: rule.text })).toEqual(uploaded)
  const odd = "\uFEFFone\r\ntwo"
  expect(await previewDocument({ name: "notes.txt", content: bytes(odd) })).toMatchObject({ format: "text", text: odd, lines: 2 })
})

test("what a rendered page would show and the text does not hold is named", async () => {
  const text = "# Flow\n![diagram](flow.png) and <img src='x.png'>\nSee [the rules](rules.md) and <https://example.com>.\n"
  const { omissions, coverage } = await previewDocument({ name: "flow.md", content: text })
  expect(omissions).toEqual(["Images were not opened (2 referenced).", "Linked pages were not read (2 referenced)."])
  for (const omission of omissions) expect(coverage).toContain(omission)
  expect((await previewDocument({ name: "flow.txt", content: text })).omissions).toEqual([])
})

const { UnsupportedCapability, InvalidInput } = OperationErrorCode
test.each<[string, DocumentInput, OperationErrorCode]>([
  ["another format", { name: "rules.pdf", content: bytes("text") }, UnsupportedCapability],
  ["an upload without a known extension", { name: "rules", content: bytes("text") }, UnsupportedCapability],
  ["bytes that are not UTF-8", { name: "rules.md", content: new Uint8Array([0xff, 0xfe, 0x41, 0x00]) }, UnsupportedCapability],
  ["a NUL", { name: "rules.txt", content: bytes("a\u0000b") }, UnsupportedCapability],
  ["a file over the limit", { name: "rules.txt", content: new Uint8Array(SUPPORTED_DOCUMENTS.maxBytes + 1) }, InvalidInput],
  ["pasted text over the limit in bytes", { name: "rules.txt", content: "é".repeat(SUPPORTED_DOCUMENTS.maxBytes / 2 + 1) }, InvalidInput],
  ["an empty name", { name: "", content: "text" }, InvalidInput],
  ["a name of two lines", { name: "rules\nversion: 9", content: "text" }, InvalidInput],
])("%s is refused", async (_, input, code) => {
  await expect(previewDocument(input)).rejects.toMatchObject({ code })
})

test("pasted text needs no extension and can be called Markdown", async () => {
  expect((await previewDocument({ name: "Release 2.0 rules", content: "text" })).format).toBe("text")
  expect((await previewDocument({ name: "Release 2.0 rules", content: "text", format: "markdown" })).format).toBe("markdown")
})
