import { z } from "zod"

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
})

export type Config = {
  // The Core database: canonical cognition, its history, Trace and dispatch.
  databaseUrl: string
  // The Memory database: derived projection storage that can be dropped and rebuilt from Core.
  memoryDatabaseUrl: string
  host: string
  port: number
}

export class ConfigurationError extends Error {
  override name = "ConfigurationError"
}

// Diagnostics name the variable and the rule it broke, never the value: it may hold a credential.
export function loadConfig(environment: Record<string, string | undefined>): Config {
  const parsed = Environment.safeParse(environment)
  if (!parsed.success) {
    const problems = parsed.error.issues.map(issue => {
      const variable = issue.path.join(".")
      return environment[variable] === undefined ? `${variable} is required` : `${variable} ${issue.message}`
    })
    throw new ConfigurationError(`Invalid configuration: ${problems.join("; ")}`)
  }
  const { DATABASE_URL, MEMORY_DATABASE_URL, HOST, PORT } = parsed.data
  if (sameDatabase(DATABASE_URL, MEMORY_DATABASE_URL)) {
    throw new ConfigurationError("Invalid configuration: MEMORY_DATABASE_URL must name another database than DATABASE_URL")
  }
  return { databaseUrl: DATABASE_URL, memoryDatabaseUrl: MEMORY_DATABASE_URL, host: HOST, port: PORT }
}

// The same server and database name. Credentials and options do not make it another database.
function sameDatabase(a: string, b: string) {
  const where = (url: string) => {
    const { hostname, port, pathname } = new URL(url)
    return `${hostname.toLowerCase()}:${port || "5432"}${decodeURIComponent(pathname)}`
  }
  return where(a) === where(b)
}
