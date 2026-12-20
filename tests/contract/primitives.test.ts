import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { Belief, BeliefDraft, BeliefRef, Id, Judgment, JudgmentRecord, JsonValue, PreparedSource, Source, SourceRef, Text } from "../../contracts"
import { belief, draft, prepared } from "./examples"

const RULE = "must not contain NUL or an unpaired surrogate"

const BROKEN = [
  ["NUL", "a\u0000b"],
  ["a high surrogate at the end", "a\ud83d"],
  ["a high surrogate before a letter", "\ud83db"],
  ["a low surrogate alone", "\ude00b"],
  ["a pair in the wrong order", "a\ude00\ud83d"],
] as const

// `\u{20BB7}` is a CJK character outside the Basic Multilingual Plane.
const VALID = [
  ["emoji", "\u{1F600}"],
  ["a ZWJ sequence", "\u{1F469}\u200d\u{1F4BB}"],
  ["combining marks", "e\u0301"],
  ["CJK outside the BMP", "\u{20BB7}\u91ce\u5bb6"],
  ["mixed scripts", "\u793e\u533a-\u0645\u0631\u062d\u0628\u0627-\u05e9\u05dc\u05d5\u05dd"],
  ["the replacement character and a noncharacter", "\ufffd\uffff"],
  ["a control character other than NUL", "a\u0001"],
] as const

function issuesOf(schema: z.ZodType, value: unknown) {
  const parsed = schema.safeParse(value)
  return (parsed.error?.issues ?? []).map(({ path, message }) => [path.join("."), message])
}

describe.each([
  ["Id", Id],
  ["Text", Text],
])("%s", (_, schema) => {
  test.each(BROKEN)("rejects %s", (_, value) => {
    expect(issuesOf(schema, value)).toEqual([["", RULE]])
  })

  test.each(VALID)("returns %s unchanged", (_, value) => {
    expect(schema.parse(value)).toBe(value)
  })
})

test("the whitespace rules are the same as before", () => {
  expect(Text.parse("  two words\n")).toBe("  two words\n")
  for (const blank of ["", " \n\t"]) expect(Text.safeParse(blank).success).toBe(false)
  for (const spaced of ["", "a b", "a\n", "\u3000a"]) expect(Id.safeParse(spaced).success).toBe(false)
})

// Vendors receive output schemas as JSON Schema, and some refuse a `pattern` that they do not know.
test("the rule does not appear in JSON Schema", () => {
  const $schema = "https://json-schema.org/draft/2020-12/schema"
  expect<object>(z.toJSONSchema(Id)).toEqual({ $schema, type: "string", pattern: "^\\S+$" })
  expect<object>(z.toJSONSchema(Text)).toEqual({ $schema, type: "string", pattern: "\\S" })
})

describe.each(BROKEN)("a record with %s", (_, broken) => {
  const { basis } = draft()
  const { source } = prepared("S-1", "a")
  const inference = draft({ kind: "inferred", claim: broken })
  const seed = { belief_id: "B-1", revision: 1 }
  const output = { type: "inferred", draft: inference, reads: [{ runId: "run-1", sequence: 0 }] }
  const results = [{ seed, status: "covered", outputs: [output] }]

  test.each<[string, z.ZodType, unknown, string]>([
    ["a Belief ID", BeliefRef, { belief_id: broken, revision: 1 }, "belief_id"],
    ["a recorded Belief", Belief, belief({ id: broken }), "id"],
    ["a claim", BeliefDraft, draft({ claim: broken }), "claim"],
    ["a subject", BeliefDraft, draft({ subject: broken }), "subject"],
    ["a scope", BeliefDraft, draft({ scope: broken }), "scope"],
    ["the reason of a Basis", BeliefDraft, draft({ basis: { ...basis, reason: broken } }), "basis.reason"],
    ["a cited Source ID", BeliefDraft, draft({ basis: { ...basis, source_refs: [{ source_id: broken }] } }), "basis.source_refs.0.source_id"],
    ["a parameter of a media type", Source, { ...source, media_type: `text/plain;name=${broken}` }, "media_type"],
    ["where a Source came from", Source, { ...source, origin: { location: broken } }, "origin.location"],
    ["an inference of a Judgment", Judgment, { results }, "results.0.outputs.0.draft.claim"],
    ["a recorded Judgment", JudgmentRecord, { operationId: "op-1", results }, "results.0.outputs.0.draft.claim"],
  ])("is refused in %s", (_, schema, value, path) => {
    expect(issuesOf(schema, value)).toEqual([[path, RULE]])
  })

  test("is refused in a Source locator", () => {
    expect(SourceRef.safeParse({ source_id: "S-1", locator: `L1${broken}` }).success).toBe(false)
  })

  test("is kept in raw JSON, also in a key", () => {
    const payload = { [broken]: [broken, { nested: broken }] }
    expect(JsonValue.parse(payload)).toEqual(payload)
  })
})

test.each([
  "text/plain",
  "image/svg+xml",
  "text/plain;charset=utf-8",
  "text/plain; charset=utf-8; name=\u{20BB7}\u91ce\u5bb6 \u{1F600}",
])("accepts the media type %s unchanged", media_type => {
  expect(Source.parse({ ...prepared("S-1", "a").source, media_type }).media_type).toBe(media_type)
})

test.each(["", "text", "text/", "text/plain;", "text plain", "text/plain charset=utf-8", "text/plain;a\nb"])(
  "still refuses the media type %j",
  media_type => {
    expect(issuesOf(Source, { ...prepared("S-1", "a").source, media_type })).toEqual([["media_type", "must be a media type"]])
  },
)

test("captured bytes may be anything", () => {
  const capture = { ...prepared("S-1", ""), bytes: new Uint8Array([0, 0xed, 0xa0, 0x80, 0xff]) }
  expect(PreparedSource.parse(capture)).toEqual(capture)
})
