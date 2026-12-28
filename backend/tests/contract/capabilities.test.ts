import { expect, test } from "bun:test"
import { API_OPERATIONS, capabilitiesOf, FEATURES, ImplementationStatus, type Operations } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"

const status = EXAMPLES.getStatus.response
const featureOf = (role: "admin" | "member", id: string, at = status) => capabilitiesOf(at, { role }).features.find(feature => feature.id === id)!

test("every operation belongs to exactly one feature", () => {
  const names = Object.values(FEATURES).flatMap(operations => Object.keys(operations))
  expect(names.toSorted()).toEqual(Object.keys(API_OPERATIONS).filter(name => name !== "getCapabilities").toSorted())
})

test("what is planned follows from the operations, and is never told as at work", () => {
  const { features } = capabilitiesOf(status, { role: "admin" })
  const planned = Object.entries(API_OPERATIONS as Operations).flatMap(([name, { status }]) => (status === ImplementationStatus.Planned ? [name] : []))
  expect(features.flatMap(({ plannedOperations }) => plannedOperations).toSorted()).toEqual(planned.toSorted())
  for (const { supported, state, reason } of features) expect([state === null, reason === null]).toEqual([supported === "none", supported === "none"])
})

test("a Member is told what the role allows", () => {
  expect(featureOf("admin", "models").permitted).toBe("all")
  expect(["models", "documents", "findings"].map(id => featureOf("member", id).permitted)).toEqual(["none", "some", "all"])
})

test("a key that only another role lacks leaves the investigation as it is", () => {
  const model = { ...status.model, state: "unconfigured" as const, reason: "model_key_missing" as const, isConfigured: false }
  expect(featureOf("admin", "models", { ...status, model }).configured).toBe(false)
  expect(featureOf("admin", "investigation", { ...status, model })).toEqual(featureOf("admin", "investigation"))
})

test("a missing key is no missing feature", () => {
  const action = { code: "store_model_key" as const, by: "admin" as const, operation: "setModelCredential" as const }
  const missing = { state: "unconfigured" as const, reason: "model_key_missing" as const, action }
  const without = { ...status, model: { ...status.model, ...missing, isConfigured: false }, investigation: { ...status.investigation, ...missing, isConfigured: false } }
  for (const id of ["models", "investigation"]) expect(featureOf("admin", id, without)).toMatchObject({ supported: "all", configured: false, ...missing })
  expect(featureOf("admin", "documents", without).configured).toBe(true)
})
