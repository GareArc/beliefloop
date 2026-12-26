import { z } from "zod"
import type { ValueOf } from "../../contracts"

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

const Environment = z.object({
  DATABASE_URL: PostgresUrl,
  // The Memory database of M3. Required, and never the Core database: projections keep their storage apart.
  MEMORY_DATABASE_URL: PostgresUrl,
  HOST: z.string().min(1, "must not be empty").default("127.0.0.1"),
  PORT: Port.default(3000),
  SETTINGS_ENCRYPTION_KEY: z.union([z.literal(""), z.string().trim().min(32, "must have at least 32 characters")]).default(""),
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
      const variable = issue.path.join(".")
      return environment[variable] === undefined ? `${variable} is required` : `${variable} ${issue.message}`
    })
    throw new ConfigurationError(`Invalid configuration: ${problems.join("; ")}`)
  }
  const { DATABASE_URL, MEMORY_DATABASE_URL, SETTINGS_ENCRYPTION_KEY, HOST, PORT, BACKGROUND_WORK } = parsed.data
  if (sameDatabase(DATABASE_URL, MEMORY_DATABASE_URL)) {
    throw new ConfigurationError("Invalid configuration: MEMORY_DATABASE_URL must name another database than DATABASE_URL")
  }
  return { databaseUrl: DATABASE_URL, memoryDatabaseUrl: MEMORY_DATABASE_URL, settingsKey: SETTINGS_ENCRYPTION_KEY || null, host: HOST, port: PORT, backgroundWork: BACKGROUND_WORK }
}

// How members sign in. Read apart from the rest, because only the server needs it: a wrong value stops the sign-in and
// with it every business operation, and leaves the health probe and the commands alone.
export type AuthConfig = {
  clientId: string
  clientSecret: string
  // The Google Workspace domain whose accounts may sign in, in lower case.
  allowedDomain: string
  // The origin that browsers use, without a slash at the end.
  publicOrigin: string
  sessionSecret: string
  // The address that becomes the first Admin, in lower case.
  bootstrapAdminEmail: string | null
}

const MIN_SECRET_LENGTH = 32
const isLocal = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1"
const Required = z.string().trim().min(1, "is required")
const AuthEnvironment = z.object({
  GOOGLE_CLIENT_ID: Required,
  GOOGLE_CLIENT_SECRET: Required,
  GOOGLE_ALLOWED_DOMAIN: Required.toLowerCase().regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/, "must be one domain, such as example.com"),
  PUBLIC_BASE_URL: Required.refine(text => {
    const url = URL.canParse(text) ? new URL(text) : null
    if (!url || url.pathname !== "/" || url.search || url.hash || url.username || url.password) return false
    return url.protocol === "https:" || (url.protocol === "http:" && isLocal(url.hostname))
  }, "must be an origin such as https://beliefloop.example.com. Only localhost may use http").transform(text => new URL(text).origin),
  SESSION_SECRET: Required.min(MIN_SECRET_LENGTH, `must have at least ${MIN_SECRET_LENGTH} characters`),
  BOOTSTRAP_ADMIN_EMAIL: z.string().trim().toLowerCase().pipe(z.union([z.literal(""), z.email()], "must be one e-mail address")).optional(),
})

// Every problem names a variable and never its value.
export function loadAuthConfig(environment: Record<string, string | undefined>): { config: AuthConfig } | { problems: string[] } {
  const parsed = AuthEnvironment.safeParse(environment)
  if (!parsed.success) {
    // The first problem of each variable is enough to correct it.
    const problems = new Map<string, string>()
    for (const { path, message } of parsed.error.issues) {
      const variable = path.join(".")
      if (!problems.has(variable)) problems.set(variable, `${variable} ${environment[variable]?.trim() ? message : "is required"}`)
    }
    return { problems: [...problems.values()] }
  }
  const { data } = parsed
  // Nobody could ever sign in with such an address.
  if (data.BOOTSTRAP_ADMIN_EMAIL && !data.BOOTSTRAP_ADMIN_EMAIL.endsWith(`@${data.GOOGLE_ALLOWED_DOMAIN}`)) {
    return { problems: ["BOOTSTRAP_ADMIN_EMAIL must be an address of GOOGLE_ALLOWED_DOMAIN"] }
  }
  return {
    config: {
      clientId: data.GOOGLE_CLIENT_ID,
      clientSecret: data.GOOGLE_CLIENT_SECRET,
      allowedDomain: data.GOOGLE_ALLOWED_DOMAIN,
      publicOrigin: data.PUBLIC_BASE_URL,
      sessionSecret: data.SESSION_SECRET,
      bootstrapAdminEmail: data.BOOTSTRAP_ADMIN_EMAIL || null,
    },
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
