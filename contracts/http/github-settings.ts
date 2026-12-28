import { z } from "zod"
import { Text, Timestamp, type ValueOf } from "../primitives"
import { Access } from "./access"
import { ApiErrorCode, HttpMethod, operation } from "./operation"
import { changeOf, ExpectedVersion, SecretChange, SecretState, settingsMeta } from "./settings"

// The one credential that this server reads GitHub with. Owner: M2. All repositories share it, and public ones are read
// without it. Which repositories it opens is up to GitHub, and each repository says that in its own `access`.

export const GitHubSettings = z.strictObject({
  ...settingsMeta,
  canChange: z.boolean().describe("False if the server has no SETTINGS_ENCRYPTION_KEY. Then the environment gives the token, and a new one answers `unavailable`. Clearing it works"),
  token: SecretState.describe("Without a token that can be read, only public repositories are read, with a small rate limit"),
})
export type GitHubSettings = z.infer<typeof GitHubSettings>

// - accepted: GitHub knows the token.
// - refused: GitHub does not accept it, for example because it is wrong, revoked or over.
// - not_set: no token was given, and none is stored that this server can read. GitHub was not asked.
// - no_answer: GitHub was not reached, limits the rate or answered otherwise. This says nothing about the token.
export const GitHubTokenOutcome = { Accepted: "accepted", Refused: "refused", NotSet: "not_set", NoAnswer: "no_answer" } as const
export type GitHubTokenOutcome = ValueOf<typeof GitHubTokenOutcome>
export const GITHUB_TEST_MEANINGS: Record<GitHubTokenOutcome, string> = {
  accepted: "GitHub accepts this token. It does not prove that the token may read a repository. The access check of each repository says that.",
  refused: "GitHub does not accept this token. It can be wrong, revoked or over. Private repositories cannot be read with it, and public ones neither until it is replaced or cleared.",
  not_set: "No token is stored that this server can read, so there is nothing to test. Public repositories work without one.",
  no_answer: "GitHub gave no usable answer in time, so this says nothing about the token. Try again later.",
}

export const GitHubTokenTest = z.strictObject({
  outcome: z.enum(GitHubTokenOutcome),
  testedAt: Timestamp,
  meaning: Text.describe("What the outcome proves and what it does not, in the words of this server. Never those of GitHub"),
  rateLimit: z
    .strictObject({ limit: z.int().nonnegative(), remaining: z.int().nonnegative(), resetsAt: Timestamp })
    .nullable()
    .describe("The hourly limit of the token. Null unless it was accepted"),
})
export type GitHubTokenTest = z.infer<typeof GitHubTokenTest>

const PATH = "/api/settings/github"

export const GITHUB_SETTINGS_OPERATIONS = {
  getGitHubSettings: operation({ method: HttpMethod.Get, path: PATH, access: Access.Admin, summary: "Whether a token is stored, and its version. Never the token", response: GitHubSettings }),
  updateGitHubSettings: operation({
    method: HttpMethod.Patch,
    path: PATH,
    access: Access.Admin,
    errors: [ApiErrorCode.Conflict],
    summary:
      "Replaces or clears the token. The next request to GitHub uses it. Repositories that GitHub refused or limited are read again within seconds. `conflict` if somebody was faster. `unavailable` if the server has no SETTINGS_ENCRYPTION_KEY to store a secret with",
    body: changeOf({ token: SecretChange }),
    response: GitHubSettings,
  }),
  testGitHubSettings: operation({
    method: HttpMethod.Post,
    path: `${PATH}/test`,
    access: Access.Admin,
    summary: "Asks GitHub in a few seconds whether it accepts a token, for free and without a change. A refusal is an answer. Whether it opens a repository says the access check of that repository",
    body: z.strictObject({ token: z.string().trim().min(1).max(4_096).optional().describe("One that is not stored yet. Leave it out to test the stored one") }),
    response: GitHubTokenTest,
  }),
  resetGitHubSettings: operation({
    method: HttpMethod.Post,
    path: `${PATH}/reset`,
    access: Access.Admin,
    errors: [ApiErrorCode.Conflict],
    summary: "Brings back the defaults and keeps the token, as in every area. This area has no other setting yet, so only the version changes. To remove the token, clear it",
    body: z.strictObject({ expectedVersion: ExpectedVersion }),
    response: GitHubSettings,
  }),
}
