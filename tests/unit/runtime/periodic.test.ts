import { expect, test } from "bun:test"
import { createPeriodicTrigger } from "../../../src/runtime/periodic"
import { ControlledClock } from "../../clock"

test("ticks at once and then regularly, and skips a tick while the last action runs", async () => {
  const clock = new ControlledClock()
  let calls = 0
  let finish = () => {}
  const trigger = createPeriodicTrigger(clock, 10, () => {
    calls += 1
    return new Promise<void>(resolve => (finish = resolve))
  })
  expect(clock.waiting).toBe(0)
  trigger.start()
  clock.advance(35)
  expect(calls).toBe(1)
  finish()
  await Bun.sleep(0)
  clock.advance(4)
  expect(calls).toBe(1)
  clock.advance(1)
  expect(calls).toBe(2)
})

test("a stop waits for the running action and lets no tick follow", async () => {
  const clock = new ControlledClock()
  const order: string[] = []
  const gate = Promise.withResolvers<void>()
  const trigger = createPeriodicTrigger(clock, 10, () => gate.promise.then(() => void order.push("action")))
  trigger.start()
  const stopped = trigger.stop().then(() => order.push("stopped"))
  gate.resolve()
  await stopped
  clock.advance(100)
  expect(order).toEqual(["action", "stopped"])
  expect(clock.waiting).toBe(0)
})

test("triggers are independent of each other", () => {
  const clock = new ControlledClock()
  const calls = { often: 0, rarely: 0, disabled: 0 }
  const counting = (name: keyof typeof calls, everyMs: number) =>
    createPeriodicTrigger(clock, everyMs, async () => void (calls[name] += 1))
  counting("disabled", 1)
  counting("rarely", 50).start()
  const often = counting("often", 10)
  often.start()
  void often.stop()
  clock.advance(100)
  expect(calls).toEqual({ often: 1, rarely: 1, disabled: 0 })
})
