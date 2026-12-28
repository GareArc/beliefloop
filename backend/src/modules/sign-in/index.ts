import { z } from "zod"
import { EmailDomain, type Id, type Timestamp } from "@beliefloop/contracts"
import type { Clock } from "../../shared/clock"
import { type Audit, AuditAction } from "../audit"
import { domainOf, type MemberPolicy } from "../members"
import type { SecretVault, Settings, SettingsService, SettingsStore } from "../settings"
import { ChangePurpose, type ChangeStore, type SetupTokens, type StoredChange } from "./ports"

export * from "./ports"
export * from "./provider"

// Which Google client and domain people sign in with, and how another one takes their place. What is in use stands in the
// settings. What is prepared stands apart from them, sealed and for a limited time, until somebody signed in with it.

const AREA = "sign_in"
const CLIENT_SECRET = "clientSecret"
const Values = z.strictObject({
  clientId: z.string().min(1),
  allowedDomain: EmailDomain,
  // From the environment of an earlier version, and in force until there is an Admin. An activation needs none, because it
  // brings its Admin along.
  bootstrapAdminEmail: z.string().nullable(),
})
export type SignInValues = z.infer<typeof Values>
export type SignInSettings = Settings<SignInValues>
export const defineSignInSettings = (settings: Pick<SettingsService, "define">): SignInSettings =>
  settings.define({ area: AREA, values: Values, defaults: { clientId: "", allowedDomain: "", bootstrapAdminEmail: null } })

export type GoogleClient = { clientId: string; clientSecret: string; allowedDomain: string }

// - absent: nothing was ever stored, so the installation waits for its first setup.
// - unusable: the client secret cannot be read. Nothing takes its place.
export type CurrentSignIn = { status: "absent" } | { status: "unusable"; version: number; values: SignInValues } | { status: "usable"; version: number; values: SignInValues; client: GoogleClient }

export async function readSignIn(settings: SignInSettings, read?: SettingsStore["read"]): Promise<CurrentSignIn> {
  const { version, origin, values, secrets } = await settings.current(read)
  if (origin === "default") return { status: "absent" }
  const { clientId, allowedDomain } = values
  const clientSecret = secrets[CLIENT_SECRET]
  return clientSecret === undefined ? { status: "unusable", version, values } : { status: "usable", version, values, client: { clientId, clientSecret, allowedDomain } }
}

export async function policyOf(settings: SignInSettings, read?: SettingsStore["read"]): Promise<MemberPolicy> {
  const current = await readSignIn(settings, read)
  return current.status === "absent" ? { allowedDomain: null, bootstrapAdminEmail: null } : current.values
}

const Candidate = z.strictObject({
  // Another one each time that something is staged, so that a sign-in proves exactly what it began with.
  revision: z.string(),
  clientId: z.string(),
  clientSecret: z.string(),
  allowedDomain: z.string(),
  // Who has to sign in. Null for a replacement, which names its Admin by account.
  adminEmail: z.string().nullable(),
  // What a replacement replaces. Null for a setup and a recovery.
  baseVersion: z.number().nullable(),
})
export type Candidate = z.infer<typeof Candidate>

export type OpenChange = Pick<StoredChange, "id" | "purpose" | "createdAt" | "createdBy" | "expiresAt"> & {
  // Null before something is staged, or if it was sealed with another key.
  candidate: Candidate | null
  sealed: string | null
}

export const CODE_LIFETIME_MS = 30 * 60_000
// From the code on, so that a redeemed one leaves at least an hour for the work at Google.
export const SETUP_LIFETIME_MS = CODE_LIFETIME_MS + 60 * 60_000
export const REPLACEMENT_LIFETIME_MS = 24 * 60 * 60_000

export type SignInChanges = {
  // A code for the first setup or for a recovery. It is shown once and never stored. Every earlier one ends.
  issueCode(purpose: "bootstrap" | "recovery"): Promise<{ code: string; expiresAt: Timestamp }>
  // Returns the claim for the cookie of this browser. Null if the code is wrong, used, over or replaced by a later one.
  redeem(code: string): Promise<{ claim: string; change: OpenChange } | null>
  claimedBy(claim: string): Promise<OpenChange | null>
  find(id: Id): Promise<OpenChange | null>
  // Null if the change is over.
  stage(change: OpenChange, content: Omit<Candidate, "revision" | "baseVersion">): Promise<OpenChange | null>
  // The one replacement that is prepared. A later one takes its place.
  prepared(): Promise<OpenChange | null>
  prepare(memberId: Id, content: Omit<Candidate, "revision" | "adminEmail">): Promise<OpenChange>
  discard(): Promise<void>
}

export type ChangePorts = { store: ChangeStore; tokens: SetupTokens; vault: SecretVault; clock: Clock; audit: Pick<Audit, "attempt" | "settled"> }

export function createSignInChanges({ store, tokens, vault, clock, audit }: ChangePorts): SignInChanges {
  const now = () => clock.now().toISOString()
  const later = (ms: number) => new Date(clock.now().getTime() + ms).toISOString()
  // Part of the seal, so that a candidate opens in its own row only.
  const placeOf = (id: Id) => `sign-in change ${id}`
  const seal = (id: Id, content: Omit<Candidate, "revision">) => vault.close(placeOf(id), JSON.stringify({ revision: crypto.randomUUID(), ...content }))
  function open({ id, purpose, createdAt, createdBy, expiresAt, candidate: sealed }: Omit<StoredChange, "codeHash" | "codeExpiresAt" | "claimHash">): OpenChange {
    const text = sealed === null ? null : vault.open(placeOf(id), sealed)
    return { id, purpose, createdAt, createdBy, expiresAt, sealed, candidate: text === null ? null : Candidate.parse(JSON.parse(text)) }
  }
  const found = async (search: Promise<StoredChange | null>) => {
    const change = await search
    return change && open(change)
  }
  const newChange = (purpose: ChangePurpose, lifetimeMs: number): StoredChange => ({
    id: `sign-in-${crypto.randomUUID()}`,
    purpose,
    createdAt: now(),
    createdBy: null,
    codeHash: null,
    codeExpiresAt: null,
    claimHash: null,
    expiresAt: later(lifetimeMs),
    candidate: null,
  })

  return {
    async issueCode(purpose) {
      const [code, expiresAt] = [tokens.create(), later(CODE_LIFETIME_MS)]
      await audit.attempt({ actor: { kind: "operator" }, action: AuditAction.SetupCodeIssued, target: null, details: { purpose } }, () =>
        store.begin({ ...newChange(purpose, SETUP_LIFETIME_MS), codeHash: tokens.idOf(code), codeExpiresAt: expiresAt }, [ChangePurpose.Bootstrap, ChangePurpose.Recovery]),
      )
      return { code, expiresAt }
    },

    async redeem(code) {
      const claim = tokens.create()
      const change = await store.redeem(tokens.idOf(code), tokens.idOf(claim), now(), purpose =>
        audit.settled({ actor: { kind: "operator" }, action: AuditAction.SetupCodeRedeemed, target: null, outcome: "applied", details: { purpose } }),
      )
      return change && { claim, change: open(change) }
    },

    claimedBy: claim => found(store.find({ claimHash: tokens.idOf(claim) }, now())),
    find: id => found(store.find({ id }, now())),

    async stage(change, content) {
      const sealed = seal(change.id, { ...content, baseVersion: null })
      return (await store.stage(change.id, sealed, now())) ? open({ ...change, candidate: sealed }) : null
    },

    prepared: () => found(store.find({ purpose: ChangePurpose.Replacement }, now())),

    async prepare(memberId, content) {
      const change = newChange(ChangePurpose.Replacement, REPLACEMENT_LIFETIME_MS)
      const prepared = { ...change, createdBy: memberId, candidate: seal(change.id, { ...content, adminEmail: null }) }
      await store.begin(prepared, [ChangePurpose.Replacement])
      return open(prepared)
    },

    discard: () => store.cancel(ChangePurpose.Replacement, now()),
  }
}

// What a signed ID token says, after its signature, issuer, audience, time and nonce were checked. Who may enter is
// decided here and not by the provider.
export type ProvenClaims = {
  issuer: string
  subject: string
  email: string
  emailVerified: boolean
  // The Google Workspace that the account belongs to. Null for a private account.
  hostedDomain: string | null
  name: string | null
  avatarUrl: string | null
}

export function refusalOf({ hostedDomain, email, emailVerified }: ProvenClaims, allowedDomain: string): "domain_not_allowed" | "email_not_verified" | null {
  if (hostedDomain?.toLowerCase() !== allowedDomain || domainOf(email) !== allowedDomain) return "domain_not_allowed"
  return emailVerified ? null : "email_not_verified"
}
