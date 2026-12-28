import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test"
import type { SQL } from "bun"
import { OperationErrorCode } from "@beliefloop/contracts"
import { createConnectionSlots } from "../../src/infrastructure/postgres/connection-slots"

// SIMULATED driver and clock, so that every step happens at a chosen moment.
const LIMIT_MS = 100
const UNANSWERED = { code: OperationErrorCode.Unavailable, message: "The database did not answer in time. A write may have happened." }
const UNSENT = { code: OperationErrorCode.Unavailable, message: "No database connection was free in time. Nothing was sent." }

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

const flush = async () => {
  for (let step = 0; step < 20; step++) await Promise.resolve()
}

function track(call: Promise<unknown>) {
  const state: { outcome?: unknown } = {}
  call.then(
    value => (state.outcome = { value }),
    reason => (state.outcome = { reason }),
  )
  return state
}

function oneSlot() {
  let opened = 0
  const slots = createConnectionSlots(() => ({ id: opened++, close: async () => {} }) as unknown as SQL, 1, LIMIT_MS)
  return { slots, opened: () => opened }
}

test("one deadline covers the wait for a slot and the work, and an expired waiter never runs", async () => {
  const { slots, opened } = oneSlot()
  const started: string[] = []
  const call = (name: string, work: () => Promise<unknown> = () => new Promise(() => {})) =>
    track(
      slots.use(() => {
        started.push(name)
        return work()
      }),
    )

  const first = call("first")
  const expired = call("expired")
  jest.advanceTimersByTime(40)
  const shortened = call("shortened")
  jest.advanceTimersByTime(20)
  const live = call("live", async () => "done")
  await flush()

  // The first call reaches its deadline together with the waiter behind it, which then has no time left.
  jest.advanceTimersByTime(40)
  await flush()
  expect(first.outcome).toMatchObject({ reason: UNANSWERED })
  expect(expired.outcome).toMatchObject({ reason: UNSENT })
  expect(started).toEqual(["first", "shortened"])
  expect(opened()).toBe(2)

  // The next caller waited 60 of its 100 ms, so its work gets the remaining 40.
  jest.advanceTimersByTime(39)
  await flush()
  expect(shortened.outcome).toBeUndefined()
  jest.advanceTimersByTime(1)
  await flush()
  expect(shortened.outcome).toMatchObject({ reason: UNANSWERED })
  expect(live.outcome).toEqual({ value: "done" })
  expect(started).toEqual(["first", "shortened", "live"])
  expect(opened()).toBe(3)

  // The one slot is neither lost nor doubled.
  const blocked = Promise.withResolvers<void>()
  let running = 0
  let most = 0
  const after = [1, 2, 3].map(() =>
    slots.use(async () => {
      most = Math.max(most, ++running)
      await blocked.promise
      running -= 1
    }),
  )
  await flush()
  blocked.resolve()
  await Promise.all(after)
  expect(most).toBe(1)
})

test("a slot that comes free after a waiter's deadline skips it, even before its timer ran, and keeps the pool", async () => {
  const { slots, opened } = oneSlot()
  const holder = Promise.withResolvers<string>()
  let ran = false
  const held = track(slots.use(() => holder.promise))
  const expired = track(slots.use(async () => (ran = true)))
  await flush()

  // Only the clock moves on. No timer runs.
  const clock = spyOn(performance, "now").mockReturnValue(performance.now() + LIMIT_MS)
  const live = track(slots.use(async () => "done"))
  holder.resolve("held")
  await flush()
  clock.mockRestore()
  expect(held.outcome).toEqual({ value: "held" })
  expect(expired.outcome).toMatchObject({ reason: UNSENT })
  expect(ran).toBe(false)
  expect(live.outcome).toEqual({ value: "done" })
  expect(opened()).toBe(1)
})
