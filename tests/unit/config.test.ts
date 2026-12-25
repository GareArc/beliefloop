import { describe, expect, test } from "bun:test"
import { ConfigurationError, loadConfig } from "../../src/shared/config"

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
      backgroundWork: "full",
    })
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
