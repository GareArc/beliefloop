import { expect, test } from "bun:test"
import { Access, API_OPERATIONS, HELPFUL_OPERATIONS, HttpMethod, OperationalState, STATUS_REASONS } from "@beliefloop/contracts/http"
import { ACTIONS } from "../../src/application/status"

test("an action names an operation that exists and that the named person may call", () => {
  for (const name of HELPFUL_OPERATIONS) expect(API_OPERATIONS[name]?.method, name).not.toBe(HttpMethod.Get)
  for (const { code, by, operation } of Object.values(ACTIONS)) {
    const expected = operation === null ? ["operator", "nobody"] : [API_OPERATIONS[operation].access === Access.Admin ? "admin" : "member"]
    expect(expected, code).toContain(by)
  }
  expect(new Set(Object.values(ACTIONS).map(({ code }) => code)).size).toBe(Object.keys(ACTIONS).length)
})

test("every state has a reason", () => {
  expect(new Set(Object.values(STATUS_REASONS))).toEqual(new Set(Object.values(OperationalState)))
})
