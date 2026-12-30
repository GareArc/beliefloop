import { expect, test } from "bun:test"
import { OperationErrorCode } from "@beliefloop/contracts"
import { toSignal } from "../../../src/modules/sources/pull-request"
import { fromScenario } from "../../github"

const content = { ...fromScenario("webLimit"), state: "merged" as const, isDraft: false }
const subject = { type: "pull_request" as const, repository: content.repository, number: content.number, headRevision: content.headRevision }

test("a merged pull request keeps its whole diff, and its coverage follows from the content alone", () => {
  expect(toSignal(subject, content)).toEqual({
    repository: "example/harbor",
    number: 41,
    headRevision: "a41f",
    diff: content.diff,
    coverage: "The whole diff of the pull request, merged into main: 1 changed file. Merged does not mean deployed.",
  })
})

test("missing files and binary content are named in the coverage", () => {
  const diff = `${content.diff}diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n`
  expect(toSignal(subject, { ...content, changedFiles: 3, diff }).coverage).toBe(
    "The diff of the pull request, merged into main, as far as GitHub shows it: it holds 2 of 3 changed files. The content of 1 binary file is not shown. Merged does not mean deployed.",
  )
  // A line of a hunk that looks like a header is no file.
  const quoted = { ...content, diff: `${content.diff}+diff --git a/x b/x\n+x\rdiff --git a/y b/y\n` }
  expect(toSignal(subject, quoted).coverage).toStartWith("The whole diff")
})

test.each([
  ["an unmerged state", { mergedAt: null }, OperationErrorCode.InvalidInput],
  ["another branch", { baseBranch: "release" }, OperationErrorCode.InvalidInput],
  ["another head revision", { headRevision: "beef" }, OperationErrorCode.InvalidInput],
  ["an empty diff in spite of changes", { diff: "" }, OperationErrorCode.Unavailable],
])("%s is not ingested", (_, change, code) => {
  expect(() => toSignal(subject, { ...content, ...change })).toThrow(expect.objectContaining({ code }))
})
