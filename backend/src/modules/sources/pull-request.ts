import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import type { PullRequestSignal } from "../ingestion"
import { COLLECTED_BRANCH, type ListedPullRequest, type PullRequestContent, type PullRequestSubject, type RemotePullRequest } from "./ports"

export const isCollected = (listed: Pick<ListedPullRequest, "baseBranch" | "mergedAt">): boolean =>
  listed.mergedAt !== null && listed.baseBranch === COLLECTED_BRANCH

// Why a pull request cannot be taken in, by its own state. Null if it can.
export function importRefusal({ baseBranch, mergedAt }: Pick<RemotePullRequest, "baseBranch" | "mergedAt">): string | null {
  if (mergedAt === null) return `This pull request is not merged. Only what was merged into ${COLLECTED_BRANCH} can be taken in`
  return baseBranch === COLLECTED_BRANCH ? null : `This pull request was merged into ${baseBranch}. Only what was merged into ${COLLECTED_BRANCH} can be taken in`
}

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

// Inside a hunk every line starts with " ", "+", "-" or "\", so these lines are headers of the diff itself.
// Only a line feed ends a line of a diff.
const countLines = (diff: string, pattern: RegExp) => diff.split("\n").filter(line => pattern.test(line)).length

// What the diff shows of the pull request and what it does not. It follows from the content alone.
export function coverageOf(content: Pick<PullRequestContent, "baseBranch" | "mergedAt" | "changedFiles" | "diff">): string {
  const { diff, changedFiles, baseBranch, mergedAt } = content
  const files = countLines(diff, /^diff --git /)
  if (files === 0 && changedFiles > 0) {
    throw new OperationError(OperationErrorCode.Unavailable, "GitHub returned an empty diff for a pull request with changes")
  }
  const binaries = countLines(diff, /^Binary files .* differ$/)
  const which = mergedAt === null ? `pull request into ${baseBranch}, which is not merged` : `pull request, merged into ${baseBranch}`
  return [
    files === changedFiles
      ? `The whole diff of the ${which}: ${counted(files, "changed file", "changed files")}.`
      : `The diff of the ${which}, as far as GitHub shows it: it holds ${files} of ${changedFiles} changed files.`,
    ...(binaries > 0 ? [`The content of ${counted(binaries, "binary file", "binary files")} is not shown.`] : []),
    ...(mergedAt === null ? [] : ["Merged does not mean deployed."]),
  ].join(" ")
}

// The signal of a merged pull request with its whole diff. Reading the same diff again gives the same operation.
export function toSignal(subject: PullRequestSubject, content: PullRequestContent): PullRequestSignal {
  const { repository, number, headRevision } = subject
  if (!isCollected(content) || content.headRevision !== headRevision) {
    throw new OperationError(OperationErrorCode.InvalidInput, "The pull request is no longer the merged state that was listed")
  }
  return { repository, number, headRevision, diff: content.diff, coverage: coverageOf(content) }
}
