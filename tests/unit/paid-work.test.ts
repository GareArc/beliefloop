import { expect, test } from "bun:test"
import { type ExecutionConfiguration, guardPaidWork, type PaidWork } from "../../src/shared/paid-work"

// The present settings, which a test changes between two steps.
function setUp() {
  const now = { version: 1, effective: "wrong", isPaused: false }
  const paidWork: PaidWork = { isPaused: async () => now.isPaused, configuration: async () => ({ version: now.version, effective: now.effective }) }
  return { now, guard: guardPaidWork(paidWork) }
}

test("a refusal lasts over every change of the settings that this work does not depend on", async () => {
  const { now, guard } = setUp()
  const admission = (await guard.admit())!
  expect([guard.halt(admission), guard.halt(admission)]).toEqual([true, false])
  for (const version of [2, 3, 4]) {
    now.version = version
    expect([await guard.admit(), guard.isHalted()]).toEqual([null, true])
  }
  now.isPaused = true
  Object.assign(now, { version: 5, effective: "corrected" })
  expect([await guard.admit(), guard.isHalted(), guard.isPaused()]).toEqual([null, false, true])
  now.isPaused = false
  expect(await guard.admit()).toEqual({ version: 5 })
})

test("what started before a change can still be refused, which says nothing about the new configuration", async () => {
  const { now, guard } = setUp()
  const early = (await guard.admit())!
  Object.assign(now, { version: 2, effective: "wrong too" })
  const late = (await guard.admit())!
  expect(guard.halt(late)).toBe(true)
  expect(guard.halt(early)).toBe(false)
  expect(await guard.admit()).toBeNull()
  Object.assign(now, { version: 3, effective: "corrected" })
  const corrected = await guard.admit()
  expect(corrected).toEqual({ version: 3 })
  guard.halt(late)
  expect(await guard.admit()).toEqual({ version: 3 })
})

test("an older read that comes in later brings nothing back", async () => {
  const reads: PromiseWithResolvers<ExecutionConfiguration>[] = []
  const configuration = () => {
    const read = Promise.withResolvers<ExecutionConfiguration>()
    reads.push(read)
    return read.promise
  }
  const guard = guardPaidWork({ isPaused: async () => false, configuration })
  const [first, second] = [guard.admit(), guard.admit()]
  reads[1]!.resolve({ version: 2, effective: "new" })
  const admission = (await second)!
  guard.halt(admission)
  reads[0]!.resolve({ version: 1, effective: "old" })
  expect(await first).toBeNull()
  const third = guard.admit()
  reads[2]!.resolve({ version: 3, effective: "new" })
  expect([await third, guard.isHalted()]).toEqual([null, true])
})
