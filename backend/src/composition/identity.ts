import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { type IdentityService, simulatedIdentity, unconfiguredIdentity } from "../application/identity"
import { memberPeople, type People, presetPeople } from "../application/people"
import { CALLBACK_PATH, createSignIn } from "../application/sign-in"
import type { SignInSettingsPorts } from "../application/sign-in-settings"
import { takeOverEnvironment } from "../application/sign-in-start"
import { createGoogleIdentityProvider } from "../infrastructure/google/identity-provider"
import { createGroupStore } from "../infrastructure/postgres/group-store"
import { createMemberStore, type PolicyOf } from "../infrastructure/postgres/member-store"
import { createSessionStore } from "../infrastructure/postgres/session-store"
import { createActivate, createChangeStore } from "../infrastructure/postgres/sign-in-store"
import { createSeal, createSessionTokens, createSetupTokens } from "../infrastructure/secrets"
import type { Interaction } from "../modules/interaction"
import { createGroups, createMembers, type Groups, type MemberPolicy, type Members } from "../modules/members"
import { createSessions, type Sessions } from "../modules/sessions"
import { createSignInChanges, defineSignInSettings, policyOf } from "../modules/sign-in"
import { systemClock, within } from "../shared/clock"
import type { IdentityOption, Readiness } from "./options"
import type { Foundation } from "./platform"

// The accounts and their sessions are null with a simulated identity, whose members come from workspace.yaml.
export type Identified = { identity: IdentityService; people: People; members: Members | null; groups: Groups | null; sessions: Sessions | null; signIn: SignInSettingsPorts | null }

export type IdentityParts = Pick<Foundation, "clock" | "log" | "database" | "directory" | "vault" | "audit"> & { settings: Foundation["settingsService"]; interaction: Pick<Interaction, "participants"> }

// Who is a member and how they sign in. There is no fallback from one kind to another.
export async function identify({ clock, log, database, directory, vault, audit, settings, interaction }: IdentityParts, option: IdentityOption): Promise<Identified> {
  const preset = { people: presetPeople(directory), members: null, groups: null, sessions: null, signIn: null }
  if (option.kind === "simulated") return { ...preset, identity: simulatedIdentity(preset.people) }
  if (option.kind === "unconfigured") return { ...preset, identity: unconfiguredIdentity(option.problems) }
  // Accounts (#86).
  const { auth, issuer } = option
  const signInSettings = defineSignInSettings(settings)
  const membersOf = (policy: PolicyOf) => createMembers({ store: createMemberStore(database, policy), clock, audit })
  const policy: PolicyOf = read => policyOf(signInSettings, read)
  const members = membersOf(policy)
  const groups = createGroups({ store: createGroupStore(database), clock })
  const people = memberPeople({ members, groups, participants: interaction.participants, preset: directory })
  // Another domain than before cuts off everybody of the earlier one. Their sessions go for good, so that the earlier
  // domain brings none back.
  const sessionStore = createSessionStore(database)
  const domain = (await policy()).allowedDomain ?? auth.legacy.signIn?.allowedDomain
  const count = domain ? await sessionStore.removeOutside(domain) : 0
  if (count > 0) log("sessions_ended", { count, reason: "The allowed domain does not cover these accounts" })

  const adminProblem = (assumed: MemberPolicy) => membersOf(async () => assumed).adminProblem()
  const problems = [...(await takeOverEnvironment({ settings: signInSettings, legacy: auth.legacy, canStore: vault !== null, adminProblem, log })), ...auth.problems]
  if (!auth.config || problems.length > 0) return { identity: unconfiguredIdentity(problems), people, members, groups, sessions: null, signIn: null }

  // Sign-in with Google (#85), its first setup and its replacement (#94).
  const { publicOrigin, sessionSecret } = auth.config
  const callbackUrl = publicOrigin + CALLBACK_PATH
  const provider = createGoogleIdentityProvider({ issuer, redirectUri: callbackUrl })
  const changes = vault && createSignInChanges({ store: createChangeStore(database), tokens: createSetupTokens(sessionSecret), vault, clock, audit })
  const sessions = createSessions({ store: sessionStore, tokens: createSessionTokens(sessionSecret), clock })
  const identity = createSignIn({
    provider,
    members,
    sessions,
    settings: signInSettings,
    changes,
    activate: createActivate(database, policy),
    audit,
    seal: createSeal(sessionSecret, "sign-in attempt v1"),
    clock,
    log,
    publicOrigin,
  })
  return { identity, people, members, groups, sessions, signIn: { settings: signInSettings, changes, provider, clock, callbackUrl } }
}

const AUTH_PROBE_MS = 2_000

// Reads the database only if it answered a moment ago, and never waits long for it.
export async function authReadiness(identity: IdentityService, isDatabaseReady: boolean): Promise<Readiness["auth"]> {
  const unknown: Readiness["auth"] = { ready: false, problems: [], state: "unknown" }
  if (!isDatabaseReady) return unknown
  const late = new OperationError(OperationErrorCode.Timeout, "The state of the sign-in could not be read in time")
  const found = await within(systemClock, AUTH_PROBE_MS, identity.state(), late).catch(() => null)
  if (!found) return unknown
  const { isSetupRequired, problems } = found
  return { ready: problems.length === 0, problems, state: problems.length > 0 ? "misconfigured" : isSetupRequired ? "setup_required" : "configured" }
}
