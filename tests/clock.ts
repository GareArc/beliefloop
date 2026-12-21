import type { Clock } from "../src/shared/clock"

type Timer = { at: number; ms: number; action: () => void }

// SIMULATED time. It stands still until a test moves it.
export class ControlledClock implements Clock {
  private readonly timers = new Set<Timer>()
  private readonly watchers = new Set<() => void>()

  constructor(private time = Date.UTC(2026, 0, 1)) {}

  now(): Date {
    return new Date(this.time)
  }

  after(ms: number, action: () => void): () => void {
    const timer = { at: this.time + ms, ms, action }
    this.timers.add(timer)
    for (const look of this.watchers) look()
    return () => void this.timers.delete(timer)
  }

  isWaitingFor(ms: number): boolean {
    return [...this.timers].some(timer => timer.ms === ms)
  }

  // Resolves once somebody waits for exactly `ms`, so that a test knows when to move the time.
  async untilWaitingFor(ms: number): Promise<void> {
    if (this.isWaitingFor(ms)) return
    const { promise, resolve } = Promise.withResolvers<void>()
    const look = () => this.isWaitingFor(ms) && resolve()
    this.watchers.add(look)
    await promise
    this.watchers.delete(look)
  }

  // Calls what falls due, in order of time, also if an earlier action added it.
  advance(ms: number): void {
    const end = this.time + ms
    for (let next = this.nextUntil(end); next; next = this.nextUntil(end)) {
      this.timers.delete(next)
      this.time = next.at
      next.action()
    }
    this.time = end
  }

  // A timer that nobody called off would keep a finished run or a stopped process alive.
  get waiting(): number {
    return this.timers.size
  }

  private nextUntil(end: number): Timer | undefined {
    return [...this.timers].filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0]
  }
}
