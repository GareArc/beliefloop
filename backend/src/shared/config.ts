import { z } from "zod"
import { EmailDomain, type ValueOf } from "@beliefloop/contracts"

// How much the server does with a paid model on its own, for development. What a person hands in is read in any case.
// See docs/paid-work.md.
export const BackgroundWork = { Full: "full", Reduced: "reduced", Off: "off" } as const
export type BackgroundWork = ValueOf<typeof BackgroundWork>

const Port = z
  .string()
  .regex(/^\d{1,5}$/, "must be a port number")
  .transform(Number)
  .pipe(z.int().max(65535, "must be a port number"))

const PostgresUrl = z.url({ protocol: /^postgres(ql)?$/, error: "must be a postgres:// URL" })

// The base URL of a model endpoint. The path belongs to it, and anything that could carry a secret does not.
export const EndpointUrl = z.url({ protocol: /^https?$/, error: "must be an http(s) URL" }).refine(
  value => {
    if (!URL.canParse(value)) return true
    const { username, password, search, hash } = new URL(value)
    return !(username || password || search || hash)
  },
  { error: "must not contain credentials, a query or a fragment" },
)
const EndpointList = z.string().transform(text => text.split(",").map(entry => entry.trim()).filter(entry => entry !== ""))

const Environment = z.object({
  DATABASE_URL: PostgresUrl,
  // The Memory database of M3. Required, and never the Core database: projections keep their storage apart.
  MEMORY_DATABASE_URL: PostgresUrl,
  HOST: z.string().min(1, "must not be empty").default("127.0.0.1"),
  PORT: Port.default(3000),
  SETTINGS_ENCRYPTION_KEY: z.union([z.literal(""), z.string().trim().min(32, "must have at least 32 characters")]).default(""),
  MODEL_ENDPOINT_ALLOWLIST: EndpointList.pipe(z.array(EndpointUrl)).default([]),
  BACKGROUND_WORK: z.enum(BackgroundWork, "must be full, reduced or off").default(BackgroundWork.Full),
})

export type Config = {
  // The Core database: canonical cognition, its history, Trace and dispatch.
  databaseUrl: string
  // The Memory database: derived projection storage that can be dropped and rebuilt from Core.
  memoryDatabaseUrl: string
  // Seals the secrets that are stored in the Core database, and is never stored there itself. Without it no secret can be
  // stored or read. The server that people use needs it.
  settingsKey?: string | null
  // Base URLs that an Admin may give to a provider of models, beside those in models.yaml. Only the operator approves them.
  modelEndpoints?: string[]
  host: string
  port: number
}
export type ServerConfig = Config & { backgroundWork: BackgroundWork }

export class ConfigurationError extends Error {
  override name = "ConfigurationError"
}

// Diagnostics name the variable and the rule it broke, never the value: it may hold a credential.
export function loadConfig(environment: Record<string, string | undefined>): ServerConfig {
  const parsed = Environment.safeParse(environment)
  if (!parsed.success) {
    const problems = parsed.error.issues.map(issue => {
      // A list has a second part, the position of the entry.
      const variable = String(issue.path[0])
      return environment[variable] === undefined ? `${variable} is required` : `${variable} ${issue.message}`
    })
    throw new ConfigurationError(`Invalid configuration: ${problems.join("; ")}`)
  }
  const { DATABASE_URL, MEMORY_DATABASE_URL, SETTINGS_ENCRYPTION_KEY, MODEL_ENDPOINT_ALLOWLIST, HOST, PORT, BACKGROUND_WORK } = parsed.data
  if (sameDatabase(DATABASE_URL, MEMORY_DATABASE_URL)) {
    throw new ConfigurationError("Invalid configuration: MEMORY_DATABASE_URL must name another database than DATABASE_URL")
  }
  return { databaseUrl: DATABASE_URL, memoryDatabaseUrl: MEMORY_DATABASE_URL, settingsKey: SETTINGS_ENCRYPTION_KEY || null, modelEndpoints: MODEL_ENDPOINT_ALLOWLIST, host: HOST, port: PORT, backgroundWork: BACKGROUND_WORK }
}

// What every sign-in needs from the deployment. Read apart from the rest, because only the server needs it: a wrong value
// stops the sign-in and with it every business operation, and leaves the health probe and most commands alone.
export type AuthConfig = {
  // The origin that browsers use, without a slash at the end.
  publicOrigin: string
  sessionSecret: string
}

// What the environment of an earlier version held about Google. It is taken over once. See `src/application/sign-in-start.ts`.
export type EnvironmentSignIn = {
  clientId: string
  clientSecret: string
  // The Google Workspace domain whose accounts may sign in, in lower case.
  allowedDomain: string
  // The address that becomes the first Admin, in lower case.
  bootstrapAdminEmail: string | null
}

export type AuthSettings = {
  // Null if there is a problem.
  config: AuthConfig | null
  problems: string[]
  legacy: {
    // The names of those that are set.
    variables: string[]
    // Null if the client and the domain are not set, or not completely.
    signIn: EnvironmentSignIn | null
    // Why it is null. Empty if neither the client nor the domain is set, which is the ordinary case.
    problems: string[]
  }
}

const MIN_SECRET_LENGTH = 32
const isLocal = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1"
const Required = z.string().trim().min(1, "is required")
const AuthEnvironment = z.object({
  PUBLIC_BASE_URL: Required.refine(text => {
    const url = URL.canParse(text) ? new URL(text) : null
    if (!url || url.pathname !== "/" || url.search || url.hash || url.username || url.password) return false
    return url.protocol === "https:" || (url.protocol === "http:" && isLocal(url.hostname))
  }, "must be an origin such as https://beliefloop.example.com. Only localhost may use http").transform(text => new URL(text).origin),
  SESSION_SECRET: Required.min(MIN_SECRET_LENGTH, `must have at least ${MIN_SECRET_LENGTH} characters`),
})
const GOOGLE = { GOOGLE_CLIENT_ID: Required, GOOGLE_CLIENT_SECRET: Required, GOOGLE_ALLOWED_DOMAIN: EmailDomain }
const LegacyEnvironment = z.object({
  ...GOOGLE,
  BOOTSTRAP_ADMIN_EMAIL: z.string().trim().toLowerCase().pipe(z.union([z.literal(""), z.email()], "must be one e-mail address")).optional(),
})

type Variables = Record<string, string | undefined>
const isSet = (environment: Variables, name: string) => Boolean(environment[name]?.trim())

// The first problem of each variable is enough to correct it. Every one names a variable and never its value.
function problemsOf(environment: Variables, { issues }: z.ZodError): string[] {
  const problems = new Map<string, string>()
  for (const { path, message } of issues) {
    const variable = path.join(".")
    if (!problems.has(variable)) problems.set(variable, `${variable} ${isSet(environment, variable) ? message : "is required"}`)
  }
  return [...problems.values()]
}

function loadLegacy(environment: Variables): AuthSettings["legacy"] {
  const variables = Object.keys(LegacyEnvironment.shape).filter(name => isSet(environment, name))
  const none = (problems: string[]) => ({ variables, signIn: null, problems })
  // The address alone says nothing about how to sign in.
  if (!Object.keys(GOOGLE).some(name => variables.includes(name))) return none([])
  const { data, error } = LegacyEnvironment.safeParse(environment)
  if (error) return none(problemsOf(environment, error))
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, GOOGLE_ALLOWED_DOMAIN: allowedDomain, BOOTSTRAP_ADMIN_EMAIL } = data
  const bootstrapAdminEmail = BOOTSTRAP_ADMIN_EMAIL || null
  // Nobody could ever sign in with such an address.
  if (bootstrapAdminEmail && !bootstrapAdminEmail.endsWith(`@${allowedDomain}`)) return none(["BOOTSTRAP_ADMIN_EMAIL must be an address of GOOGLE_ALLOWED_DOMAIN"])
  return { variables, signIn: { clientId, clientSecret, allowedDomain, bootstrapAdminEmail }, problems: [] }
}

export function loadAuthSettings(environment: Variables): AuthSettings {
  const { data, error } = AuthEnvironment.safeParse(environment)
  return {
    config: data ? { publicOrigin: data.PUBLIC_BASE_URL, sessionSecret: data.SESSION_SECRET } : null,
    problems: error ? problemsOf(environment, error) : [],
    legacy: loadLegacy(environment),
  }
}

// The same server and database name. Credentials and options do not make it another database.
function sameDatabase(a: string, b: string) {
  const where = (url: string) => {
    const { hostname, port, pathname } = new URL(url)
    return `${hostname.toLowerCase()}:${port || "5432"}${decodeURIComponent(pathname)}`
  }
  return where(a) === where(b)
}
