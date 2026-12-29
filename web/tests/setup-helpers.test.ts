import { Authentication, ConnectionFact, ConnectionOutcome, SignInError } from "@beliefloop/contracts/http"
import { describe, expect, test } from "vitest"
import {
  cleanReturnToPath,
  connectionFactKey,
  connectionOutcomeKey,
  deriveSetupStage,
  isAdminEmailInDomain,
  parseSignInError,
  signInErrorKeys,
} from "@/features/auth/setup-helpers"
import { en } from "@/i18n/messages/en"

describe("web auth setup helpers", () => {
  test("parses known signInError values and normalizes unknown ones to failed", () => {
    expect(parseSignInError("")).toBeNull()
    expect(parseSignInError("?foo=bar")).toBeNull()
    expect(parseSignInError("?signInError=setup_required")).toBe(SignInError.SetupRequired)
    expect(parseSignInError("?signInError=wrong_account")).toBe(SignInError.WrongAccount)
    expect(parseSignInError("?signInError=not_a_real_code")).toBe(SignInError.Failed)
  })

  test("strips signInError while preserving other query parameters", () => {
    expect(cleanReturnToPath("https://app.example.com/findings?topic=t1&signInError=expired")).toBe("/findings?topic=t1")
    expect(cleanReturnToPath("https://app.example.com/inbox?signInError=cancelled")).toBe("/inbox")
  })

  test("every SignInError, ConnectionOutcome, and ConnectionFact maps to a real i18n key", () => {
    for (const code of Object.values(SignInError)) {
      const keys = signInErrorKeys(code)
      expect(en[keys.title]).toBeDefined()
      expect(en[keys.detail]).toBeDefined()
    }
    for (const outcome of Object.values(ConnectionOutcome)) {
      expect(en[connectionOutcomeKey(outcome)]).toBeDefined()
    }
    for (const fact of Object.values(ConnectionFact)) {
      expect(en[connectionFactKey(fact)]).toBeDefined()
    }
  })

  test("derives setup stage from operator problems and code redemption state", () => {
    const base = {
      authentication: Authentication.Google,
      initialized: false,
      codeRedeemed: false,
      callbackUrl: "https://app.example.com/api/auth/google/callback",
      problems: [] as string[],
    }
    expect(deriveSetupStage({ ...base, problems: ["PUBLIC_BASE_URL is missing"] })).toBe("problems")
    expect(deriveSetupStage({ ...base, codeRedeemed: true, problems: ["SETTINGS_ENCRYPTION_KEY is missing"] })).toBe("problems")
    expect(deriveSetupStage(base)).toBe("redeem")
    expect(deriveSetupStage({ ...base, codeRedeemed: true })).toBe("configure")
    expect(deriveSetupStage({ ...base, initialized: true, codeRedeemed: true })).toBe("configure")
  })

  test("checks whether adminEmail belongs to allowedDomain", () => {
    expect(isAdminEmailInDomain("Alex@Example.com", "example.com")).toBe(true)
    expect(isAdminEmailInDomain("alex@sub.example.com", "example.com")).toBe(false)
    expect(isAdminEmailInDomain("alex@other.com", "example.com")).toBe(false)
    expect(isAdminEmailInDomain("not-an-email", "example.com")).toBe(false)
  })
})
