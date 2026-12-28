import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import type { PullRequestSignal } from "../ingestion"
import { COLLECTED_BRANCH, type ListedPullRequest, type PullRequestContent, type PullRequestSubject } from "./ports"

export const isCollected = (listed: Pick<ListedPullRequest, "baseBranch" | "mergedAt">): boolean =>
  listed.mergedAt !== null && listed.baseBranch === COLLECTED_BRANCH

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

// Inside a hunk every line starts with " ", "+", "-" or "\", so these lines are headers of the diff itself.
// Only a line feed ends a line of a diff.
const countLines = (diff: string, pattern: RegExp) => diff.split("\n").filter(line => pattern.test(line)).length

// The signal of a merged pull request with its whole diff. Its coverage says what the diff does not show, and it
// follows from the content alone, so that reading the same diff again gives the same operation.
export function toSignal(subject: PullRequestSubject, content: PullRequestContent): PullRequestSignal {
  const { repository, number, headRevision } = subject
  if (!isCollected(content) || content.headRevision !== headRevision) {
    throw new OperationError(OperationErrorCode.InvalidInput, "The pull request is no longer the merged state that was listed")
  }
  const { diff, changedFiles } = content
  const files = countLines(diff, /^diff --git /)
  if (files === 0 && changedFiles > 0) {
    throw new OperationError(OperationErrorCode.Unavailable, "GitHub returned an empty diff for a pull request with changes")
  }
  const binaries = countLines(diff, /^Binary files .* differ$/)
  return {
    repository,
    number,
    headRevision,
    diff,
    coverage: [
      files === changedFiles
        ? `The whole diff of the pull request, merged into ${COLLECTED_BRANCH}: ${counted(files, "changed file", "changed files")}.`
        : `The diff of the pull request, merged into ${COLLECTED_BRANCH}, as far as GitHub shows it: it holds ${files} of ${changedFiles} changed files.`,
      ...(binaries > 0 ? [`The content of ${counted(binaries, "binary file", "binary files")} is not shown.`] : []),
      "Merged does not mean deployed.",
    ].join(" "),
  }
}
