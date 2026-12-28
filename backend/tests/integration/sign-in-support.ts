import { AUTH_EXCHANGES, type Exchange, type ExchangeResult, HttpMethod, type Session, type SetupProgress, type SetupStatus } from "@beliefloop/contracts/http"
import { type Application, compose, type CompositionOptions } from "../../src/composition"
import { loadAuthSettings } from "../../src/shared/config"
import type { Clock } from "../../src/shared/clock"
import { Browser } from "../browser"
import { startSimulatedGoogle } from "../simulated-google"
import { createEmptyDatabase, memoryUrlOf } from "./support"

// SIMULATED: Google and every person. Everything else is the composed application with PostgreSQL.

export const ORIGIN = "http://localhost:3000"
export const KEY = "simulated-settings-key-of-32-characters"
export const DEPLOYMENT = { PUBLIC_BASE_URL: ORIGIN, SESSION_SECRET: "simulated-session-secret-of-32-characters" }
export const CLIENT = { clientId: "simulated-client", clientSecret: "simulated-client-secret" }
export const NEXT = { clientId: "simulated-next-client", clientSecret: "simulated-next-secret" }
// What an earlier version had in its environment.
export const LEGACY = { GOOGLE_CLIENT_ID: CLIENT.clientId, GOOGLE_CLIENT_SECRET: CLIENT.clientSecret, GOOGLE_ALLOWED_DOMAIN: "example.com", BOOTSTRAP_ADMIN_EMAIL: "mira@example.com" }

const PEOPLE = {
  mira: { sub: "google-1", email: "mira@example.com", name: "Mira Novak", hd: "example.com" },
  ben: { sub: "google-2", email: "ben@example.com", name: "Ben Ruiz", hd: "example.com" },
  unverified: { sub: "google-3", email: "mira@example.com", name: "Mira", hd: "example.com", email_verified: false },
  private: { sub: "google-4", email: "mira@example.com", name: "Mira" },
  ann: { sub: "google-5", email: "ann@other.example", name: "Ann Lee", hd: "other.example" },
  // Mira after the company moved to another domain. Google keeps the subject.
  movedMira: { sub: "google-1", email: "mira@other.example", name: "Mira Novak", hd: "other.example" },
  // Somebody else, who has the address of Mira today.
  heir: { sub: "google-6", email: "mira@example.com", name: "Mira Heir", hd: "example.com" },
}

export function startGoogle() {
  const google = startSimulatedGoogle({ ...CLIENT, redirectUri: `${ORIGIN}/api/auth/google/callback`, people: PEOPLE })
  google.register(NEXT.clientId, NEXT.clientSecret)
  return google
}
export type Google = ReturnType<typeof startGoogle>

export type Start = { environment?: Record<string, string>; key?: string | null; clock?: Clock; more?: Partial<CompositionOptions> }

// One database that several servers can use, at the same time or one after another.
export async function createInstallation(google: Google) {
  const database = await createEmptyDatabase()
  const running = new Set<Application>()
  const logged: { event: string; [field: string]: unknown }[] = []
  async function start({ environment = {}, key = KEY, clock, more }: Start = {}): Promise<Application> {
    const app = await compose(
      { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), settingsKey: key, host: "127.0.0.1", port: 0 },
      { log: (event, fields) => void logged.push({ event, ...fields }), clock, identity: { kind: "google", auth: loadAuthSettings({ ...DEPLOYMENT, ...environment }), issuer: { url: google.issuer, allowHttp: true } }, ...more },
    )
    running.add(app)
    return app
  }
  async function stop(app: Application): Promise<void> {
    running.delete(app)
    await app.close()
  }
  return {
    url: database.url,
    logged,
    start,
    stop,
    restart: async (app: Application, options?: Start) => (await stop(app), start(options)),
    async drop() {
      await Promise.all([...running].map(stop))
      await database.drop()
    },
  }
}
export type Installation = Awaited<ReturnType<typeof createInstallation>>

type Name = keyof typeof AUTH_EXCHANGES
type Answer<K extends Name> = NonNullable<ExchangeResult<(typeof AUTH_EXCHANGES)[K]>["body"]>

// A browser of one person at one server.
export class Visitor extends Browser {
  constructor(private app: Application) {
    super(ORIGIN, request => this.app.api.fetch(request))
  }

  // The same browser after the server started again, or at another process.
  moveTo(app: Application): this {
    this.app = app
    return this
  }

  async call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const response = await this.request(path, { method, body: method === HttpMethod.Get ? undefined : (body ?? {}) })
    return { status: response.status, body: await response.json() }
  }

  // Rejects unless the step succeeds.
  async step<K extends Name>(name: K, body?: unknown): Promise<Answer<K>> {
    const { method, path } = AUTH_EXCHANGES[name] as Exchange
    const answer = await this.call(method, path, body)
    if (answer.status !== 200) throw new Error(`${name} answered ${JSON.stringify(answer)}`)
    return answer.body
  }

  // A navigation to Google and back. Returns where the browser ends.
  async go(name: "startSetupSignIn" | "activateSignInSettings" | "signIn", as: string, returnTo = "/"): Promise<string> {
    return this.finish(await this.leave(name, as, returnTo))
  }
  // The same up to the callback, which nobody has called yet.
  async leave(name: "startSetupSignIn" | "activateSignInSettings" | "signIn", as: string, returnTo = "/"): Promise<URL> {
    const response = await this.request(`${AUTH_EXCHANGES[name].path}?${new URLSearchParams({ returnTo })}`)
    if (response.status !== 302) throw new Error(`${name} answered ${response.status}: ${await response.text()}`)
    const authorization = new URL(response.headers.get("Location")!)
    authorization.searchParams.set("as", as)
    return this.answerOf(authorization)
  }

  // Null if nobody is signed in.
  async who(): Promise<Session["member"] | null> {
    const { status, body } = await this.call("GET", "/api/session")
    if (status === 401) return null
    if (status !== 200) throw new Error(`The session answered ${status}`)
    return body.member
  }

  status = (): Promise<SetupStatus> => this.step("getSetupStatus")
  redeem = (code: string): Promise<SetupProgress> => this.step("redeemSetupCode", { code })
}

export const replaceBy = (value: string) => ({ action: "replace" as const, value })
export const STAGED = { clientId: CLIENT.clientId, clientSecret: replaceBy(CLIENT.clientSecret), allowedDomain: "example.com", adminEmail: "mira@example.com" }

// The whole first setup by Mira.
export async function setUp(app: Application): Promise<Visitor> {
  const { code } = await app.identity.issueSetupCode({ isRecovery: false })
  const mira = new Visitor(app)
  await mira.redeem(code)
  await mira.step("saveSetupSignIn", STAGED)
  const end = await mira.go("startSetupSignIn", "mira")
  if (end !== `${ORIGIN}/`) throw new Error(`The setup ended at ${end}`)
  return mira
}

export const errorOf = ({ status, body }: { status: number; body: any }) => [status, body.error?.code]
