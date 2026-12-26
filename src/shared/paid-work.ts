// What a worker asks before it takes up work that needs a paid model call. It never replaces the gate at the call itself:
// it only keeps a worker from claiming what the gate would refuse.
export type PaidWork = {
  // Whether an Admin paused all paid calls.
  isPaused(): Promise<boolean>
  // Changes with every change of the model settings, and never otherwise.
  configurationVersion(): Promise<number>
}

// For a caller without a deployment, such as an evaluation. Nothing pauses it, and a halt lasts as long as the process.
export const UNSUPERVISED: PaidWork = { isPaused: async () => false, configurationVersion: async () => 0 }

// The configuration that a piece of work starts with.
export type Admission = { version: number }

export type PaidWorkGuard = {
  // Asks anew, before each claim. Null while paid calls are paused, or while the present configuration is known to be wrong.
  admit(): Promise<Admission | null>
  // The provider refused the configuration, or it is incomplete. Every other task would fail in the same way, so nothing is
  // admitted until the configuration changes. True the first time for this configuration.
  halt(admission: Admission): boolean
  // Both as they were found last. A person may ask at any time, and asking costs no query.
  isHalted(): boolean
  isPaused(): boolean
}

export function guardPaidWork({ isPaused, configurationVersion }: PaidWork): PaidWorkGuard {
  let refused: number | null = null
  let paused = false
  return {
    async admit() {
      const [version, now] = await Promise.all([configurationVersion(), isPaused()])
      // Another configuration may work. It says nothing about the pause, which only a person ends.
      if (refused !== null && refused !== version) refused = null
      paused = now
      return paused || refused !== null ? null : { version }
    },
    // It is about the configuration that the work started with, which can be an older one than the present.
    halt({ version }) {
      if (refused !== null && refused >= version) return false
      refused = version
      return true
    },
    isHalted: () => refused !== null,
    isPaused: () => paused,
  }
}
