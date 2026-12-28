import { ApiError, ApiErrorCode, type Handlers, type SIGN_IN_OPERATIONS, type SignInSettings as SignInView } from "@beliefloop/contracts/http"
import { type IdentityProvider, type OpenChange, readSignIn, REPLACEMENT_LIFETIME_MS, type SignInChanges, type SignInSettings } from "../modules/sign-in"
import type { Clock } from "../shared/clock"
import { testConnection } from "./connection-test"
import { metaOf, secretOf } from "./settings"
import { keyRequired, secretFor } from "./sign-in-setup"

export type SignInSettingsPorts = {
  settings: SignInSettings
  // Null if the server has no key for secrets.
  changes: SignInChanges | null
  provider: Pick<IdentityProvider, "check">
  clock: Clock
  callbackUrl: string
}

// How an Admin replaces the Google client or the domain. Nothing here changes how people sign in: `activateSignInSettings`
// does, once the same Admin has signed in with what was prepared. Null if the members are simulated.
export function createSignInSettingsHandlers(ports: SignInSettingsPorts | null): Handlers<typeof SIGN_IN_OPERATIONS> {
  if (!ports) {
    const refuse = async () => {
      throw new ApiError(ApiErrorCode.Unsupported, "The members of this server are simulated, and nobody signs in")
    }
    return { getSignInSettings: refuse, prepareSignInSettings: refuse, testSignInSettings: refuse, discardSignInSettings: refuse }
  }
  const { settings, changes, provider, clock, callbackUrl } = ports
  const conflict = (message: string) => new ApiError(ApiErrorCode.Conflict, message)

  const preparedOf = ({ createdAt, createdBy, expiresAt, candidate }: Pick<OpenChange, "createdAt" | "createdBy" | "expiresAt" | "candidate">): SignInView["prepared"] =>
    candidate && { clientId: candidate.clientId, allowedDomain: candidate.allowedDomain, baseVersion: candidate.baseVersion!, preparedAt: createdAt, preparedBy: createdBy!, expiresAt }

  async function view(prepared?: SignInView["prepared"]): Promise<SignInView> {
    const [current, change] = [await settings.current(), prepared === undefined && changes ? await changes.prepared() : null]
    const { clientId, allowedDomain } = current.values
    return { ...metaOf(current), clientId, allowedDomain, clientSecret: secretOf(current, "clientSecret"), callbackUrl, canChange: changes !== null, prepared: prepared ?? (change && preparedOf(change)) }
  }

  return {
    getSignInSettings: () => view(),

    async prepareSignInSettings({ body: { expectedVersion, validateOnly, clientId, clientSecret: given, allowedDomain }, viewerId }) {
      if (!changes) throw keyRequired()
      const current = await readSignIn(settings)
      if (current.status === "absent" || current.version !== expectedVersion) throw conflict("Somebody changed the sign-in settings meanwhile. Fetch them again")
      const earlier = await changes.prepared()
      const clientSecret = given?.value ?? secretFor(clientId, [earlier?.candidate, current.status === "usable" ? current.client : null])
      if (clientSecret === undefined) throw new ApiError(ApiErrorCode.InvalidInput, "body: clientSecret is required, because the server has none that it can read for this client")
      const content = { clientId, clientSecret, allowedDomain, baseVersion: expectedVersion }
      if (!validateOnly) return view(preparedOf(await changes.prepare(viewerId, content)))
      const now = clock.now()
      return view(preparedOf({ createdAt: now.toISOString(), createdBy: viewerId, expiresAt: new Date(now.getTime() + REPLACEMENT_LIFETIME_MS).toISOString(), candidate: { ...content, revision: "", adminEmail: null } }))
    },

    async testSignInSettings({ body: { subject } }) {
      if (subject === "prepared") {
        const candidate = (await changes?.prepared())?.candidate
        if (!candidate) throw conflict("Nothing is prepared")
        return testConnection(provider, candidate, clock)
      }
      const current = await readSignIn(settings)
      if (current.status !== "usable") throw conflict("The stored client secret cannot be read. Prepare another one")
      return testConnection(provider, current.client, clock)
    },

    async discardSignInSettings() {
      await changes?.discard()
      return view()
    },
  }
}
