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
  BACKGROUND_WORK: z.enum(BackgroundWork, "must be full, reduced or off").default(BackgroundWork.Full),
})

export type Config = {
  // The Core database: canonical cognition, its history, Trace and dispatch.
  databaseUrl: string
  // The Memory database: derived projection storage that can be dropped and rebuilt from Core.
  memoryDatabaseUrl: string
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
  const { DATABASE_URL, MEMORY_DATABASE_URL, HOST, PORT, BACKGROUND_WORK } = parsed.data
  if (sameDatabase(DATABASE_URL, MEMORY_DATABASE_URL)) {
    throw new ConfigurationError("Invalid configuration: MEMORY_DATABASE_URL must name another database than DATABASE_URL")
  }
  return { databaseUrl: DATABASE_URL, memoryDatabaseUrl: MEMORY_DATABASE_URL, host: HOST, port: PORT, backgroundWork: BACKGROUND_WORK }
}

// The same server and database name. Credentials and options do not make it another database.
function sameDatabase(a: string, b: string) {
  const where = (url: string) => {
    const { hostname, port, pathname } = new URL(url)
    return `${hostname.toLowerCase()}:${port || "5432"}${decodeURIComponent(pathname)}`
  }
  return where(a) === where(b)
}
