// Run by tests as a process of its own: the real CLI with SIMULATED cognitive services. It can kill itself at one boundary of
// an attempt, its clock can run ahead, and its Investigator can ignore a stop. Dream and Memory are the real ones.
import { ActorKind, OperationError, OperationErrorCode, type PublicationResult, TraceEventName, type ValueOf } from "@beliefloop/contracts"
import { DEFAULT_SETTINGS, type Platform, type Settings } from "../../src/composition"
import { runCli } from "../../src/cli"
import { createGitHubReader } from "../../src/infrastructure/github/reader"
import { systemClock } from "../../src/shared/clock"
import { logToConsole } from "../../src/shared/log"
import { RecordingTickets } from "../doubles/tickets"
import { simulatedModels, simulatedServices } from "../simulated-services"
import { OUTSIDE_ONLY } from "./dispatch-support"
import { encoderA } from "./memory-support"

export const Boundary = {
  Claim: "claim",
  ModelCall: "model call",
  Judgment: "judgment",
  Commit: "commit",
  // Of a review.
  ReviewCall: "model call of the review",
  Disposition: "disposition",
  Publication: "publication",
} as const
export type Boundary = ValueOf<typeof Boundary>
export type ProcessOptions = {
  vendorUrl: string
  ticketUrl: string
  githubUrl?: string
  diesAfter?: Boundary
  clockAheadMs?: number
  ignoresStop?: boolean
  settings?: Partial<Settings>
  // Compares words by their hash instead of loading the local model.
  hashesWords?: boolean
  // Names the variable of the model key. The usual one always has a value here.
  keyEnv?: string
}

if (import.meta.main) {
  const { vendorUrl, ticketUrl, githubUrl, diesAfter, clockAheadMs = 0, ignoresStop, settings, hashesWords, keyEnv } = JSON.parse(process.env.SIMULATION!) as ProcessOptions
  const reached = (boundary: Boundary) => {
    if (boundary === diesAfter) process.kill(process.pid, "SIGKILL")
  }
  // The Tickets live in the process of the test, so they survive a kill.
  class RemoteTickets extends RecordingTickets {
    override async publish(...input: Parameters<RecordingTickets["publish"]>) {
      const answer = await fetch(ticketUrl, { method: "POST", body: JSON.stringify(input[0]) })
      if (!answer.ok) throw new OperationError(OperationErrorCode.Unavailable, "Simulated outage of the Tickets")
      const result = (await answer.json()) as PublicationResult
      reached(Boundary.Publication)
      return result
    }
  }
  const bindServices = (platform: Platform) => {
    const { commit } = platform.core
    platform.core.commit = async (...input) => {
      const result = await commit(...input)
      if (input[1].actor.kind === ActorKind.Investigator) reached(Boundary.Commit)
      return result
    }
    const services = simulatedServices(platform, new RemoteTickets(), { around: investigator => ({
      async investigate(unit, context) {
        const { trace } = context
        return investigator.investigate(unit, {
          ...context,
          signal: ignoresStop ? new AbortController().signal : context.signal,
          trace: {
            ...trace,
            async recordJudgment(...input) {
              reached(Boundary.ModelCall)
              const recorded = await trace.recordJudgment(...input)
              reached(Boundary.Judgment)
              return recorded
            },
          },
        })
      },
    }) })
    const { review } = services.reviewer
    services.reviewer.review = (input, context) =>
      review(input, {
        ...context,
        trace: {
          ...context.trace,
          async record(event) {
            const decides = event.name === TraceEventName.DispositionRecorded
            if (decides) reached(Boundary.ReviewCall)
            const recorded = await context.trace.record(event)
            if (decides) reached(Boundary.Disposition)
            return recorded
          },
        },
      })
    return services
  }
  await runCli(process.argv.slice(2), {
    clock: { ...systemClock, now: () => new Date(Date.now() + clockAheadMs) },
    modelDefaults: simulatedModels(vendorUrl, keyEnv),
    ...(githubUrl && { github: createGitHubReader({ apiUrl: githubUrl }) }),
    ...(hashesWords && { encoder: encoderA() }),
    settings: { ...DEFAULT_SETTINGS, allowance: OUTSIDE_ONLY, ...settings },
    bindServices,
    log(event, fields) {
      logToConsole(event, fields)
      if (event === "attempt_started") reached(Boundary.Claim)
    },
  })
}
