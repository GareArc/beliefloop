import { describe, expect, test } from "bun:test"
import { ConfigurationError, loadAuthSettings, loadConfig } from "../../src/shared/config"

const DATABASE_URL = "postgres://user:hunter2@db.internal:5432/app"
const MEMORY_DATABASE_URL = "postgres://user:hunter2@db.internal:5432/app_memory"
const BOTH = { DATABASE_URL, MEMORY_DATABASE_URL }

function diagnosticFor(environment: Record<string, string>): string {
  try {
    loadConfig(environment)
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError)
    return (error as Error).message
  }
  throw new Error("Expected the configuration to be rejected")
}

describe("loadConfig", () => {
  test("applies documented defaults", () => {
    expect(loadConfig(BOTH)).toEqual({
      databaseUrl: DATABASE_URL,
      memoryDatabaseUrl: MEMORY_DATABASE_URL,
      host: "127.0.0.1",
      port: 3000,
      settingsKey: null,
      modelEndpoints: [],
      backgroundWork: "full",
    })
  })

  test("reads the approved addresses of models as a list", () => {
    const MODEL_ENDPOINT_ALLOWLIST = " https://models.example.com/v1, http://localhost:11434/v1 ,"
    expect(loadConfig({ ...BOTH, MODEL_ENDPOINT_ALLOWLIST }).modelEndpoints).toEqual(["https://models.example.com/v1", "http://localhost:11434/v1"])
    expect(loadConfig({ ...BOTH, MODEL_ENDPOINT_ALLOWLIST: "" }).modelEndpoints).toEqual([])
  })

  test("names a missing variable", () => {
    expect(diagnosticFor({ MEMORY_DATABASE_URL })).toBe("Invalid configuration: DATABASE_URL is required")
  })

  test("requires the Memory database and never falls back to the Core database", () => {
    expect(diagnosticFor({ DATABASE_URL })).toBe("Invalid configuration: MEMORY_DATABASE_URL is required")
  })

  test.each([
    ["the same URL", DATABASE_URL],
    ["other credentials and options", "postgresql://other:secret@DB.internal/app?sslmode=disable"],
  ])("refuses a Memory database that is the Core database: %s", (_, memory) => {
    const diagnostic = diagnosticFor({ DATABASE_URL, MEMORY_DATABASE_URL: memory })
    expect(diagnostic).toBe("Invalid configuration: MEMORY_DATABASE_URL must name another database than DATABASE_URL")
    expect(diagnostic).not.toContain("hunter2")
  })

  test.each([
    ["wrong scheme", { MEMORY_DATABASE_URL, DATABASE_URL: "mysql://user:hunter2@db.internal/app" }, "DATABASE_URL"],
    ["unparseable URL", { MEMORY_DATABASE_URL, DATABASE_URL: "hunter2" }, "DATABASE_URL"],
    ["empty URL", { MEMORY_DATABASE_URL, DATABASE_URL: "" }, "DATABASE_URL"],
    ["wrong Memory scheme", { DATABASE_URL, MEMORY_DATABASE_URL: "mysql://user:hunter2@db.internal/m" }, "MEMORY_DATABASE_URL"],
    ["empty port", { ...BOTH, PORT: "" }, "PORT"],
    ["non-numeric port", { ...BOTH, PORT: "hunter2" }, "PORT"],
    ["out of range port", { ...BOTH, PORT: "70000" }, "PORT"],
    ["empty host", { ...BOTH, HOST: "" }, "HOST"],
    ["a pattern in place of an address", { ...BOTH, MODEL_ENDPOINT_ALLOWLIST: "https://models.example.com/v1,*.hunter2" }, "MODEL_ENDPOINT_ALLOWLIST"],
    ["an approved address with credentials", { ...BOTH, MODEL_ENDPOINT_ALLOWLIST: "https://a:hunter2@models.example.com" }, "MODEL_ENDPOINT_ALLOWLIST"],
    ["unknown amount of background work", { ...BOTH, BACKGROUND_WORK: "hunter2" }, "BACKGROUND_WORK"],
  ])("rejects %s without echoing the value", (_, environment, variable) => {
    const diagnostic = diagnosticFor(environment)
    expect(diagnostic).toContain(variable)
    expect(diagnostic).not.toContain("hunter2")
    expect(diagnostic).not.toContain("db.internal")
  })

  test("reports every problem at once", () => {
    expect(diagnosticFor({ PORT: "nope" })).toBe(
      "Invalid configuration: DATABASE_URL is required; MEMORY_DATABASE_URL is required; PORT must be a port number",
    )
  })
})

describe("the sign-in settings", () => {
  const complete = {
    GOOGLE_CLIENT_ID: "client",
    GOOGLE_CLIENT_SECRET: "client-secret",
    GOOGLE_ALLOWED_DOMAIN: "Example.COM",
    PUBLIC_BASE_URL: "https://beliefloop.example.com/",
    SESSION_SECRET: "s".repeat(32),
    BOOTSTRAP_ADMIN_EMAIL: "Admin@Example.com",
  }
  const problemsOf = (change: Record<string, string | undefined>) => {
    const { legacy, problems } = loadAuthSettings({ ...complete, ...change })
    return [...legacy.problems, ...problems]
  }

  test("are normalized", () => {
    expect(loadAuthSettings(complete)).toEqual({
      config: { publicOrigin: "https://beliefloop.example.com", sessionSecret: "s".repeat(32) },
      problems: [],
      legacy: {
        variables: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_ALLOWED_DOMAIN", "BOOTSTRAP_ADMIN_EMAIL"],
        signIn: { clientId: "client", clientSecret: "client-secret", allowedDomain: "example.com", bootstrapAdminEmail: "admin@example.com" },
        problems: [],
      },
    })
    expect(loadAuthSettings({ ...complete, BOOTSTRAP_ADMIN_EMAIL: "" })).toMatchObject({ legacy: { signIn: { bootstrapAdminEmail: null } } })
  })

  test("have no default: every missing one is named, and those of Google only if one of them is set", () => {
    const nothing = Object.fromEntries(Object.keys(complete).map(name => [name, undefined]))
    expect(problemsOf(nothing)).toEqual(["PUBLIC_BASE_URL is required", "SESSION_SECRET is required"])
    // The setup asks for these, and compose.yaml passes an empty text for each.
    expect(loadAuthSettings({ ...complete, GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "", GOOGLE_ALLOWED_DOMAIN: "" }).legacy).toEqual({ variables: ["BOOTSTRAP_ADMIN_EMAIL"], signIn: null, problems: [] })
    expect(problemsOf({ ...nothing, GOOGLE_CLIENT_ID: "client" })).toEqual(["GOOGLE_CLIENT_SECRET is required", "GOOGLE_ALLOWED_DOMAIN is required", "PUBLIC_BASE_URL is required", "SESSION_SECRET is required"])
    expect(problemsOf({ GOOGLE_CLIENT_ID: undefined })).toEqual(["GOOGLE_CLIENT_ID is required"])
    expect(problemsOf({ GOOGLE_ALLOWED_DOMAIN: " " })).toEqual(["GOOGLE_ALLOWED_DOMAIN is required"])
  })

  test.each([
    [{ GOOGLE_ALLOWED_DOMAIN: "*" }],
    [{ GOOGLE_ALLOWED_DOMAIN: "example.com,other.com" }],
    [{ PUBLIC_BASE_URL: "http://beliefloop.example.com" }],
    [{ PUBLIC_BASE_URL: "https://beliefloop.example.com/app" }],
    [{ SESSION_SECRET: "short" }],
    [{ BOOTSTRAP_ADMIN_EMAIL: "admin@other.com" }],
  ])("refuse %p without repeating the value", change => {
    const [[name, value]] = Object.entries(change) as [[string, string]]
    const problems = problemsOf(change)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toStartWith(name)
    if (value.length > 1) expect(problems[0]).not.toContain(value)
  })

  test("allow http on this machine only", () => {
    for (const url of ["http://localhost:5173", "http://127.0.0.1:3000"]) expect(problemsOf({ PUBLIC_BASE_URL: url })).toEqual([])
  })
})
