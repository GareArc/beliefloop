import { describe, expect, test } from "bun:test"
import { ConfigurationError, loadConfig } from "../../src/shared/config"

const DATABASE_URL = "postgres://user:hunter2@db.internal:5432/app"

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
    expect(loadConfig({ DATABASE_URL })).toEqual({ databaseUrl: DATABASE_URL, host: "127.0.0.1", port: 3000 })
  })

  test("names a missing variable", () => {
    expect(diagnosticFor({})).toBe("Invalid configuration: DATABASE_URL is required")
  })

  test.each([
    ["wrong scheme", { DATABASE_URL: "mysql://user:hunter2@db.internal/app" }, "DATABASE_URL"],
    ["unparseable URL", { DATABASE_URL: "hunter2" }, "DATABASE_URL"],
    ["empty URL", { DATABASE_URL: "" }, "DATABASE_URL"],
    ["empty port", { DATABASE_URL, PORT: "" }, "PORT"],
    ["non-numeric port", { DATABASE_URL, PORT: "hunter2" }, "PORT"],
    ["out of range port", { DATABASE_URL, PORT: "70000" }, "PORT"],
    ["empty host", { DATABASE_URL, HOST: "" }, "HOST"],
  ])("rejects %s without echoing the value", (_, environment, variable) => {
    const diagnostic = diagnosticFor(environment)
    expect(diagnostic).toContain(variable)
    expect(diagnostic).not.toContain("hunter2")
    expect(diagnostic).not.toContain("db.internal")
  })

  test("reports every problem at once", () => {
    expect(diagnosticFor({ PORT: "nope" })).toBe(
      "Invalid configuration: DATABASE_URL is required; PORT must be a port number",
    )
  })
})
