import type { OperationError } from "@beliefloop/contracts"

// The one source of time and of waiting for Runtime, Runner and the recorder, so that a test can control both.
export interface Clock {
  now(): Date
  // Calls `action` once after `ms`. The returned function calls it off.
  after(ms: number, action: () => void): () => void
}

// A longer timer would fire at once.
const LONGEST_TIMER_MS = 2 ** 31 - 1

export const systemClock: Clock = {
  now: () => new Date(),
  after(ms, action) {
    const timer = setTimeout(action, Math.min(ms, LONGEST_TIMER_MS))
    return () => clearTimeout(timer)
  },
}

// Resolves after `ms`, or as soon as `signal` aborts.
export function pause(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const end = () => {
      callOff()
      signal.removeEventListener("abort", end)
      resolve()
    }
    const callOff = clock.after(ms, end)
    signal.addEventListener("abort", end)
    if (signal.aborted) end()
  })
}

// Settles like `work`, or rejects with `late` if that takes longer than `ms`.
export function within<T>(clock: Clock, ms: number, work: Promise<T>, late: OperationError): Promise<T> {
  return new Promise((resolve, reject) => {
    const callOff = clock.after(ms, () => reject(late))
    work.then(resolve, reject).finally(callOff)
  })
}
