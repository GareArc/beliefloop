import type { Examples, NamedExamples } from "./examples"
import { GITHUB_TEST_MEANINGS, type GITHUB_SETTINGS_OPERATIONS, type GitHubSettings, type GitHubTokenOutcome, type GitHubTokenTest } from "./github-settings"

type Names = keyof typeof GITHUB_SETTINGS_OPERATIONS

const at = (minute: number) => `2026-12-20T09:${String(minute).padStart(2, "0")}:00.000Z`
const imported: GitHubSettings = { version: 1, origin: "environment", updatedAt: at(0), updatedBy: null, canChange: true, token: { isSet: true, isReadable: true } }
const changed: GitHubSettings = { ...imported, version: 2, origin: "stored", updatedAt: at(40), updatedBy: "alex" }

const tested = (outcome: GitHubTokenOutcome): GitHubTokenTest => ({ outcome, testedAt: at(41), meaning: GITHUB_TEST_MEANINGS[outcome], rateLimit: null })

export const GITHUB_SETTINGS_EXAMPLES: Pick<Examples, Names> = {
  getGitHubSettings: { response: imported },
  updateGitHubSettings: { body: { expectedVersion: 1, token: { action: "replace", value: "github_pat_example-not-a-real-token" } }, response: changed },
  testGitHubSettings: { body: {}, response: { ...tested("accepted"), rateLimit: { limit: 5000, remaining: 4980, resetsAt: at(59) } } },
  resetGitHubSettings: { body: { expectedVersion: 1 }, response: changed },
}

const conflict = { conflict: { stale: "Somebody changed these settings meanwhile. Read them again" } }
export const GITHUB_SETTINGS_NAMED: Pick<NamedExamples, Names> = {
  getGitHubSettings: {
    responses: {
      neverSet: { summary: "Nothing was ever stored. Public repositories work", value: { version: 0, origin: "default", updatedAt: null, updatedBy: null, canChange: true, token: { isSet: false, isReadable: true } } },
      environment_only: { summary: "A server without SETTINGS_ENCRYPTION_KEY. The environment gives the token, and no other one can be stored", value: { version: 0, origin: "environment", updatedAt: null, updatedBy: null, canChange: false, token: { isSet: true, isReadable: true } } },
      unreadable: { summary: "Stored under another encryption key. Replace it", value: { ...changed, token: { isSet: false, isReadable: false } } },
    },
  },
  updateGitHubSettings: {
    responses: { cleared: { summary: "After `clear`. An environment variable does not bring it back", value: { ...changed, token: { isSet: false, isReadable: true } } } },
    failures: { ...conflict, invalid_input: { unusable: "The token holds a character that cannot be sent to GitHub" }, unavailable: { noKey: "SETTINGS_ENCRYPTION_KEY is required to store a secret" } },
  },
  testGitHubSettings: {
    responses: {
      refused: { summary: "A refusal is an answer", value: tested("refused") },
      notSet: { summary: "There is no token to test", value: tested("not_set") },
      noAnswer: { summary: "GitHub was not reached or limits the rate", value: tested("no_answer") },
    },
  },
  resetGitHubSettings: { failures: conflict },
}
