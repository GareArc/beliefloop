import { sql } from "drizzle-orm"
import { SYNC_HISTORY, API_OPERATIONS, Authentication, SESSION_COOKIE } from "../../contracts/http"
import { type IdentityService, unauthenticated } from "../../src/application/identity"
import { createIntakeService } from "../../src/application/intake"
import { createMemberHandlers } from "../../src/application/members"
import { createOrganizationHandlers, defineWorkspace } from "../../src/application/organization"
import { memberPeople } from "../../src/application/people"
import { createTopicHandlers } from "../../src/application/topics"
import { createWorkspaceHandlers } from "../../src/application/workspace"
import { createApi, notBuilt } from "../../src/http/api"
import type { Database } from "../../src/infrastructure/postgres/database"
import { createGroupStore } from "../../src/infrastructure/postgres/group-store"
import { createIntakeStore } from "../../src/infrastructure/postgres/intake-store"
import { createInteractionStore } from "../../src/infrastructure/postgres/interaction-store"
import { createMemberStore } from "../../src/infrastructure/postgres/member-store"
import { memberSessions } from "../../src/infrastructure/postgres/schema/members"
import { createSettingsStore } from "../../src/infrastructure/postgres/settings-store"
import { createTopicStore } from "../../src/infrastructure/postgres/topic-store"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import { createInteraction, type InteractionPorts } from "../../src/modules/interaction"
import { createGroups, createMembers, type Members, type VerifiedIdentity } from "../../src/modules/members"
import { createSettings } from "../../src/modules/settings"
import { createSources } from "../../src/modules/sources"
import { createTopics } from "../../src/modules/topics"
import { auditIn } from "../audit"
import { ControlledClock } from "../clock"
import { ScriptedModel } from "../doubles/model"
import { FakeGitHub } from "../github"
import { directory } from "../identity"
import { ingestionHarness } from "../ingestion-harness"
import { createStoredCore } from "./canonical"

export const BOOTSTRAP = "ada@example.com"

const UPLOADS = { name: "Upload limits", description: "How large a file may be" }

// SIMULATED. What Google would have proved about an invented person.
export const identityOf = (name: string, email: string, subject = `google-${email}`): VerifiedIdentity => ({
  issuer: "https://accounts.example.com",
  subject,
  email,
  name,
  avatarUrl: `https://example.com/${encodeURIComponent(email)}.png`,
})
export const ADA = identityOf("Ada Osei", BOOTSTRAP)
export const BEN = identityOf("Ben Ruiz", "ben@example.com")
export const CLEO = identityOf("Cleo Maas", "cleo@example.com")

export const createStoredMembers = (database: Database, clock = new ControlledClock(), bootstrapAdminEmail: string | null = BOOTSTRAP, allowedDomain = "example.com") =>
  createMembers({ store: createMemberStore(database, async () => ({ allowedDomain, bootstrapAdminEmail })), clock, audit: auditIn(database, clock) })

// SIMULATED sign-in: whoever `start` names gets a session, without Google and with a token that is stored as it is. The
// accounts, their role and the end of a session are those of the members module and its tables.
function sessionsOf(database: Database, members: Members, clock: ControlledClock) {
  const authenticate: IdentityService["authenticate"] = async ({ cookies }) => {
    const [session] = await database.db.select().from(memberSessions).where(sql`${memberSessions.id} = ${cookies[SESSION_COOKIE] ?? ""}`)
    const account = session && (await members.find(session.memberId))
    if (!session || !account?.isActive) throw unauthenticated()
    return { memberId: account.id, role: account.role, expiresAt: session.expiresAt }
  }
  async function start(memberId: string): Promise<string> {
    const [id, now] = [crypto.randomUUID(), clock.now()]
    await database.db.insert(memberSessions).values({ id, publicId: crypto.randomUUID(), memberId, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 60 * 60_000).toISOString() })
    return id
  }
  return { authenticate, start }
}

// One server process with real accounts. Everything but the sign-in, the model and GitHub is the real thing.
export function serveMembers(database: Database, { clock = new ControlledClock(), deliver }: { clock?: ControlledClock; deliver?: InteractionPorts["deliver"] } = {}) {
  const core = createStoredCore(database)
  const { ingestion } = ingestionHarness({ lifecycle: core, gateway: new ScriptedModel([]), store: createPostgresTraceStore(database) })
  const interaction = createInteraction({ store: createInteractionStore(database), beliefs: core, deliver: deliver ?? ingestion.human.deliver, tagsOf: () => topics.bind([UPLOADS]), clock, attempts: 1, retryDelayMs: 1, leaseMs: 60_000 })
  const { catalog } = createCanonicalStores(database)
  const topics = createTopics({ store: createTopicStore(database), tickets: interaction, beliefsOf: catalog.named, clock, activeAt: 1 })
  const sources = createSources({ store: createIntakeStore(database, SYNC_HISTORY), github: new FakeGitHub([]), ingestion, canonical: core, clock, log: () => {}, findings: interaction })
  const members = createStoredMembers(database, clock)
  const groups = createGroups({ store: createGroupStore(database), clock })
  const people = memberPeople({ members, groups, participants: interaction.participants, preset: directory })
  const settings = createSettings({ store: createSettingsStore(database), vault: null, clock, log: () => {} })
  const workspace = defineWorkspace(settings, directory.workspace)
  const { authenticate, start } = sessionsOf(database, members, clock)
  const logged: unknown[] = []
  const api = createApi(
    API_OPERATIONS,
    {
      ...notBuilt(API_OPERATIONS),
      ...createWorkspaceHandlers({ workspace: async () => ({ id: directory.workspace.id, name: (await workspace.current()).values.name }), people, interaction, topics, canonical: core, clock, session: { mode: "live", note: null }, authentication: Authentication.Google, welcome: async () => ({ setupCompletedAt: null, onboardedAt: null }) }),
      ...createMemberHandlers({ people, members }),
      ...createOrganizationHandlers({ workspaceId: directory.workspace.id, workspace, people, groups }),
      ...createTopicHandlers(topics),
      ...createIntakeService({ sources, tickets: interaction, tokenState: async () => ({ isSet: false, isReadable: true }), now: () => clock.now() }),
    },
    { log: (...entry) => void logged.push(entry), authenticate, publicOrigin: null },
  )

  async function send(session: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await api.request(path, {
      method,
      headers: { ...(session !== null && { Cookie: `${SESSION_COOKIE}=${session}` }), ...(method !== "GET" && { "Content-Type": "application/json" }), ...headers },
      ...(method !== "GET" && { body: JSON.stringify(body ?? {}) }),
    })
    return { status: response.status, body: (await response.json()) as any }
  }
  // Signs the person in and returns what they can do.
  async function signIn(identity: VerifiedIdentity) {
    const { id } = await members.signIn(identity)
    const session = await start(id)
    const call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => send(session, method, path, body, headers)
    return { id, session, call, get: async (path: string) => {
      const { status, body } = await call("GET", path)
      if (status !== 200) throw new Error(`${status}: ${JSON.stringify(body)}`)
      return body
    } }
  }
  return { api, members, groups, interaction, topics, sources, clock, logged, send, signIn }
}
export type Person = Awaited<ReturnType<ReturnType<typeof serveMembers>["signIn"]>>

export const errorOf = ({ status, body }: { status: number; body: any }) => [status, body.error?.code]
