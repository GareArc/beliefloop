// Run by reliability-intake.test.ts and reliability-feedback.test.ts as a process of its own: the real CLI with a SIMULATED
// sign-in, embedding, GitHub and vendor of the model. It can kill itself at one boundary of an admission, and its clock can
// run ahead.
import { ActorKind, type ValueOf } from "@beliefloop/contracts"
import { runCli } from "../../src/cli"
import { systemClock } from "../../src/shared/clock"
import { logToConsole } from "../../src/shared/log"
import { RecordingTickets } from "../doubles/tickets"
import { SIMULATED_IDENTITY } from "../identity"
import { simulatedModels, simulatedServices } from "../simulated-services"
import { encoderA } from "./memory-support"

export const Boundary = {
  // The model has answered, and nothing is written yet.
  Answered: "answered",
  // Lifecycle has committed, and nobody has written that the work is over.
  Committed: "committed",
  Settled: "settled",
} as const
export type Boundary = ValueOf<typeof Boundary>
export type ProcessOptions = { vendorUrl: string; gitHubUrl?: string; diesAfter?: Boundary; clockAheadMs?: number }

if (import.meta.main) {
  const { vendorUrl, gitHubUrl, diesAfter, clockAheadMs = 0 } = JSON.parse(process.env.SIMULATION!) as ProcessOptions
  const reached = (boundary: Boundary) => {
    if (boundary === diesAfter) process.kill(process.pid, "SIGKILL")
  }
  await runCli(process.argv.slice(2), {
    clock: { ...systemClock, now: () => new Date(Date.now() + clockAheadMs) },
    identity: SIMULATED_IDENTITY,
    encoder: encoderA(),
    modelDefaults: simulatedModels(vendorUrl),
    gitHubUrl,
    bindServices(platform) {
      const { commit } = platform.core
      platform.core.commit = async (...input) => {
        const isAdmission = input[1].actor.kind === ActorKind.Provider
        if (isAdmission) reached(Boundary.Answered)
        const result = await commit(...input)
        if (isAdmission) reached(Boundary.Committed)
        return result
      }
      return simulatedServices(platform, new RecordingTickets())
    },
    log(event, fields) {
      logToConsole(event, fields)
      if (event === "delivery_settled" || event === "resolution_processed") reached(Boundary.Settled)
    },
  })
}
