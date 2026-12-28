import { z } from "zod"
import { type Id, OperationError, OperationErrorCode } from "@beliefloop/contracts"
import {
  ApiError,
  ApiErrorCode,
  GITHUB_TEST_MEANINGS,
  type GITHUB_SETTINGS_OPERATIONS,
  type GitHubSettings,
  GitHubTokenOutcome,
  type GitHubTokenTest,
  type Handlers,
  SettingsArea,
} from "@beliefloop/contracts/http"
import type { Log } from "../shared/log"
import type { CurrentSettings, Settings, SettingsActor, SettingsService } from "../modules/settings"
import { AccessRefused, type Sources } from "../modules/sources"
import { metaOf, secretOf } from "./settings"

const TOKEN = "token"

export type GitHubCredential = Settings<Record<string, never>>
export const defineGitHubCredential = (settings: Pick<SettingsService, "define">): GitHubCredential =>
  settings.define({ area: SettingsArea.GitHub, values: z.strictObject({}), defaults: {} })

// The committed token of this moment. One that another encryption key sealed cannot be read, and counts as none.
export const readGitHubToken = async (credential: Pick<GitHubCredential, "current">): Promise<string | undefined> => (await credential.current()).secrets[TOKEN]
export const gitHubTokenState = async (credential: Pick<GitHubCredential, "current">) => secretOf(await credential.current(), TOKEN)
export const importGitHubToken = (credential: Pick<GitHubCredential, "importOnce">, token: string | undefined) =>
  credential.importOnce(() => (token?.trim() ? { values: {}, secrets: { [TOKEN]: token.trim() } } : null))

// A header can carry these only. `fetch` would fail with every request, and nothing would say why.
function checkToken(token: string | undefined): void {
  if (token !== undefined && !/^[\x21-\x7e]+$/.test(token)) throw new OperationError(OperationErrorCode.InvalidInput, "The token holds a character that cannot be sent to GitHub")
}

export type GitHubSettingsPorts = {
  credential: GitHubCredential
  // Whether the server has a key to seal the token with.
  canStoreToken: boolean
  sources: Pick<Sources, "checkToken" | "tokenChanged">
  now(): Date
  log: Log
}

export function createGitHubSettingsHandlers({ credential, canStoreToken, sources, now, log }: GitHubSettingsPorts): Handlers<typeof GITHUB_SETTINGS_OPERATIONS> {
  const viewOf = (settings: CurrentSettings<unknown>): GitHubSettings => ({ ...metaOf(settings), canChange: canStoreToken, token: secretOf(settings, TOKEN) })
  const actorOf = (memberId: Id): SettingsActor => ({ kind: "member", memberId })

  const stale = () => new ApiError(ApiErrorCode.Conflict, "Somebody changed these settings meanwhile. Read them again")
  function shown(settings: CurrentSettings<unknown> | null): GitHubSettings {
    if (!settings) throw stale()
    return viewOf(settings)
  }

  async function askGitHub(token: string | undefined): Promise<Pick<GitHubTokenTest, "outcome" | "rateLimit">> {
    if (token === undefined) return { outcome: GitHubTokenOutcome.NotSet, rateLimit: null }
    try {
      return { outcome: GitHubTokenOutcome.Accepted, rateLimit: await sources.checkToken(token) }
    } catch (error) {
      if (error instanceof AccessRefused) return { outcome: GitHubTokenOutcome.Refused, rateLimit: null }
      if (error instanceof OperationError) return { outcome: GitHubTokenOutcome.NoAnswer, rateLimit: null }
      throw error
    }
  }

  return {
    getGitHubSettings: async () => viewOf(await credential.current()),

    async updateGitHubSettings({ body: { expectedVersion, validateOnly, token }, viewerId }) {
      const change = { actor: actorOf(viewerId), expectedVersion, secrets: { [TOKEN]: token } }
      const check = (next: CurrentSettings<unknown>) => checkToken(next.secrets[TOKEN])
      if (validateOnly) {
        const { next } = await credential.prepare(change)
        if ((await credential.current()).version !== expectedVersion) throw stale()
        check(next)
        return viewOf(next)
      }
      const changed = shown(await credential.change(change, check))
      // The token is stored already. If this fails, each repository is read again once its own pause is over.
      await sources.tokenChanged().catch(() => log("github_refusals_kept"))
      return changed
    },

    async testGitHubSettings({ body }) {
      checkToken(body.token)
      const tested = await askGitHub(body.token ?? (await readGitHubToken(credential)))
      return { ...tested, testedAt: now().toISOString(), meaning: GITHUB_TEST_MEANINGS[tested.outcome] }
    },

    resetGitHubSettings: async ({ body: { expectedVersion }, viewerId }) =>
      shown(await credential.change({ actor: actorOf(viewerId), expectedVersion, values: credential.defaults, action: "reset" })),
  }
}
