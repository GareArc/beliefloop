import type { Clock } from "../shared/clock"

export type PeriodicTrigger = {
  start(): void
  // No tick follows. Resolves once the running action has ended.
  stop(): Promise<void>
}

// Calls `action` at once and then every `everyMs`. A tick that falls due while the action still runs is skipped. Leave
// a trigger unstarted to disable it.
export function createPeriodicTrigger(clock: Clock, everyMs: number, action: () => Promise<void>): PeriodicTrigger {
  let callOff = () => {}
  let running: Promise<void> | null = null

  const tick = () => {
    callOff = clock.after(everyMs, tick)
    running ??= action().finally(() => {
      running = null
    })
  }
  return {
    start() {
      callOff()
      tick()
    },
    async stop() {
      callOff()
      await running
    },
  }
}
