// Run by dispatch-recovery.test.ts as a process of its own: the real CLI with SIMULATED cognitive services. It can kill
// itself at one boundary of an attempt, its clock can run ahead, and its Investigator can ignore a stop.
import { type ReviewDesk, type ValueOf } from "../../contracts"
import type { Platform } from "../../src/composition"
import { runCli } from "../../src/cli"
import { systemClock } from "../../src/shared/clock"
import { logToConsole } from "../../src/shared/log"
import { simulatedModels, simulatedServices } from "../simulated-services"

export const Boundary = {
  Claim: "claim",
  ModelCall: "model call",
  Judgment: "judgment",
  Commit: "commit",
  Publication: "publication",
} as const
export type Boundary = ValueOf<typeof Boundary>
export type ProcessOptions = {
  vendorUrl: string
  deskUrl: string
  diesAfter?: Boundary
  clockAheadMs?: number
  ignoresStop?: boolean
}

if (import.meta.main) {
  const { vendorUrl, deskUrl, diesAfter, clockAheadMs = 0, ignoresStop } = JSON.parse(process.env.SIMULATION!) as ProcessOptions
  const reached = (boundary: Boundary) => {
    if (boundary === diesAfter) process.kill(process.pid, "SIGKILL")
  }
  // Lives in the process of the test, so it survives a kill.
  const desk = {
    async publish(publication) {
      reached(Boundary.Commit)
      const reviews = await (await fetch(deskUrl, { method: "POST", body: JSON.stringify(publication) })).json()
      reached(Boundary.Publication)
      return reviews
    },
  } as ReviewDesk
  const bindServices = (platform: Platform) =>
    simulatedServices(platform, desk, investigator => ({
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
    }))
  await runCli(process.argv.slice(2), {
    clock: { ...systemClock, now: () => new Date(Date.now() + clockAheadMs) },
    modelConfig: simulatedModels(vendorUrl),
    bindServices,
    log(event, fields) {
      logToConsole(event, fields)
      if (event === "attempt_started") reached(Boundary.Claim)
    },
  })
}
