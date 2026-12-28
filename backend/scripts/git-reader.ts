import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import type { GitHubReader, ListedPullRequest } from "../src/modules/sources"

export type SquashCommit = { number: number; title: string; commit: string; mergedAt: string }

// Runs git on a clone. A blobless clone fetches the content of a file when it is first read.
export async function git(clone: string, args: string[], signal?: AbortSignal): Promise<string> {
  const child = Bun.spawn(["git", "-c", "gc.auto=0", "-C", clone, ...args], { stdout: "pipe", stderr: "ignore", signal })
  const [bytes, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), child.exited])
  signal?.throwIfAborted()
  if (code !== 0) throw new OperationError(OperationErrorCode.Unavailable, `git ${args[0]} ended with ${code}`)
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new OperationError(OperationErrorCode.UnsupportedCapability, "The diff holds bytes that are not UTF-8 text")
  }
}

const SQUASHED = /^(.*) \(#(\d+)\)$/

// The pull requests that were squashed into the branch, the last merged first. One that landed twice stands here once.
export async function squashCommits(clone: string, { until, since }: { until: string; since: string }): Promise<SquashCommit[]> {
  const log = await git(clone, ["log", "--first-parent", `--since=${since}`, "--format=%H%x09%cI%x09%s", until])
  const found = log.split("\n").flatMap(line => {
    const [commit = "", time = "", subject = ""] = line.split("\t")
    const [, title, number] = SQUASHED.exec(subject) ?? []
    return title && number ? [{ number: Number(number), title, commit, mergedAt: new Date(time).toISOString() }] : []
  })
  return found.filter(({ number }, index) => found.findIndex(other => other.number === number) === index)
}

export async function readSquash(clone: string, commit: string, signal?: AbortSignal) {
  const range = [`${commit}^`, commit]
  const names = await git(clone, ["diff", "--name-only", "-M", ...range], signal)
  const diff = await git(clone, ["diff", "--no-color", "--no-ext-diff", "-M", ...range], signal)
  return { files: names.split("\n").filter(Boolean), diff }
}

// FOR SCRIPTS ONLY. Reads merged pull requests from a clone where the REST API of GitHub is not available. It shows only
// what `selected` names. The revision is the squash commit, because the head of the branch is not in a clone.
export function createGitReader(clone: string, repository: string, selected: SquashCommit[], branch = "main"): GitHubReader {
  const toListed = ({ number, title, commit, mergedAt }: SquashCommit): ListedPullRequest => ({
    number,
    title,
    baseBranch: branch,
    headRevision: commit,
    mergedAt,
    updatedAt: mergedAt,
  })
  const check = (name: string) => {
    if (name !== repository) throw new OperationError(OperationErrorCode.InvalidInput, `This clone holds ${repository} only`)
  }
  const unsupported = async () => {
    throw new OperationError(OperationErrorCode.UnsupportedCapability, "A clone knows no account and no other repository")
  }
  return {
    readAccount: unsupported,
    listRepositories: unsupported,
    readRepository: unsupported,
    async checkAccess(name, signal) {
      check(name)
      await git(clone, ["rev-parse", "HEAD"], signal)
    },
    async listPullRequests(name) {
      check(name)
      const pullRequests = selected.map(toListed).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      return { pullRequests, hasNext: false }
    },
    async readPullRequest(name, number, signal) {
      check(name)
      const found = selected.find(pullRequest => pullRequest.number === number)
      if (!found) throw new OperationError(OperationErrorCode.InvalidInput, "This pull request was not selected")
      const { files, diff } = await readSquash(clone, found.commit, signal)
      const { baseBranch, headRevision, mergedAt } = toListed(found)
      return { baseBranch, headRevision, mergedAt, changedFiles: files.length, diff }
    },
    async checkToken() {
      throw new OperationError(OperationErrorCode.UnsupportedCapability, "A clone is read without a token")
    },
  }
}
