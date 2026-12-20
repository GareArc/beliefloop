import { z } from "zod"

const Port = z
  .string()
  .regex(/^\d{1,5}$/, "must be a port number")
  .transform(Number)
  .pipe(z.int().max(65535, "must be a port number"))

const Environment = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: "must be a postgres:// URL" }),
  HOST: z.string().min(1, "must not be empty").default("127.0.0.1"),
  PORT: Port.default(3000),
})

export type Config = {
  databaseUrl: string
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
  const { DATABASE_URL, HOST, PORT } = parsed.data
  return { databaseUrl: DATABASE_URL, host: HOST, port: PORT }
}
