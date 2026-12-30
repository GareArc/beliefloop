import { afterAll, expect, test } from "bun:test"
import { PULL_REQUESTS } from "../../evals/development/scenario"
import { serveGitHubDouble } from "../../scripts/github-double"
import { urlOf } from "../../scripts/own-database"
import { createGitHubReader } from "../../src/infrastructure/github/reader"

const double = serveGitHubDouble(0, ["webLimit"])
afterAll(() => double.stop(true))
const github = createGitHubReader({ apiUrl: double.url.origin })
const { repository, number, title, diff, headRevision, mergedAt } = PULL_REQUESTS.webLimit

test("the real reader reads the GitHub double, which says that it is one", async () => {
  await github.checkAccess(repository)
  const { pullRequests, hasNext } = await github.listPullRequests(repository, 1)
  expect({ hasNext, numbers: pullRequests.map(each => each.number) }).toEqual({ hasNext: false, numbers: [number] })
  expect(await github.readPullRequest(repository, number)).toEqual({ repository, number, title, state: "merged", isDraft: false, baseBranch: "main", headRevision, mergedAt, changedFiles: 1, diff })
  expect((await fetch(`${double.url.origin}/repos/${repository}/pulls`)).headers.get("X-Simulated")).toContain("no GitHub")
})

test("a pull request exists only after it was merged there", async () => {
  const { number: later } = PULL_REQUESTS.mobileLimit
  await expect(github.readPullRequest(repository, later)).rejects.toThrow("does not know")
  await fetch(`${double.url.origin}/merge/mobileLimit`, { method: "POST" })
  expect((await github.readPullRequest(repository, later)).headRevision).toBe(PULL_REQUESTS.mobileLimit.headRevision)
  expect((await github.listPullRequests(repository, 1)).pullRequests.map(each => each.number)).toEqual([later, number])
})

test.each(["beliefloop", "beliefloop_memory", "postgres", "test_1", "beliefloop_demography", 'beliefloop_demo"; drop'])(
  "the scripts of the demo refuse the database %s",
  name => {
    expect(() => urlOf(name)).toThrow("Nothing was changed")
  },
)
