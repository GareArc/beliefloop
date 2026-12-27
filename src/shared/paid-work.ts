// What a worker asks before it takes up work that needs a paid model call. It never replaces the gate at the call itself:
// it only keeps a worker from claiming what the gate would refuse.
export type PaidWork = {
  // Whether an Admin paused all paid calls.
  isPaused(): Promise<boolean>
  // What the calls of this work are made with at present.
  configuration(): Promise<ExecutionConfiguration>
}

// `effective` stands for everything that can make a provider refuse the calls of one kind of work, and for nothing else. Two
// are compared and never read, because it can follow from a credential: it stays in this process, and no log, trace, answer or
// diagnostic may hold it. `version` is the one of the settings that it was read from. It rises with every change, also with one
// that this work does not depend on, and only orders what was read.
export type ExecutionConfiguration = { version: number; effective: string }

// For a caller without a deployment, such as an evaluation. Nothing pauses it, and a halt lasts as long as the process.
export const UNSUPERVISED: PaidWork = { isPaused: async () => false, configuration: async () => ({ version: 0, effective: "" }) }

// The configuration that a piece of work starts with, by the version of the settings in which this process first met it.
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

export function guardPaidWork({ isPaused, configuration }: PaidWork): PaidWorkGuard {
  let refused: number | null = null
  let present: ExecutionConfiguration = { version: -1, effective: "" }
  let since = 0
  let paused = false
  return {
    async admit() {
      const [found, now] = await Promise.all([configuration(), isPaused()])
      // Several ask at once, so an older answer can come after a newer one.
      if (found.version > present.version) {
        if (present.version < 0 || found.effective !== present.effective) since = found.version
        present = found
      }
      // Another configuration may work. It says nothing about the pause, which only a person ends.
      if (refused !== null && refused !== since) refused = null
      paused = now
      return paused || refused !== null ? null : { version: since }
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
