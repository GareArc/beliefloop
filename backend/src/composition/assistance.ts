import { OperationError, OperationErrorCode, RunKind } from "@beliefloop/contracts"
import { createAssistantHandlers } from "../application/assistant"
import { createAssistantStore } from "../infrastructure/postgres/assistant-store"
import { FindingOrder, type Interaction } from "../modules/interaction"
import { createAnswering, createAssistant, type PublishedTickets, withoutContent } from "../modules/assistant"
import { createTraceRecorder } from "../modules/trace"
import { createPeriodicTrigger, type PeriodicTrigger } from "../runtime/periodic"
import { createRunner } from "../runtime/runner"
import { within } from "../shared/clock"
import { toFailure } from "./background"
import type { Cognition } from "./cognition"
import { stopTimeOf } from "./options"
import type { Foundation } from "./platform"

export type AssistanceParts = Pick<Foundation, "clock" | "log" | "settings" | "database" | "traces" | "memory" | "models" | "modelSettings" | "paidWorkOf"> & Pick<Cognition, "interaction">

// Published Tickets alone, the newest first. What names a Belief of a search can be any number, so the limit counts where they
// are looked up.
export const createTicketReads = (interaction: Pick<Interaction, "list" | "citing">): PublishedTickets => ({
  search: async (text, limit) => (await interaction.list({ text, limit })).findings,
  async about(beliefs, limit) {
    const ids = await interaction.citing({ beliefs }, { order: FindingOrder.Newest, limit })
    return ids.length > 0 ? (await interaction.list({ ids, limit })).findings : []
  },
})

const RECOVER_EVERY_MS = 10_000

// The assistant that answers the questions of one member (#125). It gets the reads of the shared knowledge and of published
// Tickets, and nothing that writes to either.
export function createAssistance({ clock, log, settings, database, traces, memory, models, modelSettings, paidWorkOf, interaction }: AssistanceParts) {
  const { graceMs } = settings
  const now = () => clock.now()
  const runner = createRunner({ clock, log, graceMs, recorderOf: run => withoutContent(createTraceRecorder({ store: traces, now }, run)) })
  const assistant = createAssistant({
    store: createAssistantStore(database),
    write: createAnswering({ read: memory.read, tickets: createTicketReads(interaction), gateway: models.generation(RunKind.Assistant) }),
    run: runner.run,
    paidWork: paidWorkOf(RunKind.Assistant),
    async modelProblem() {
      const own = (await modelSettings.readiness()).problems.filter(({ role }) => role === RunKind.Assistant)
      if (own.length === 0) return null
      return own.some(({ code }) => code === "key_missing") ? "key_missing" : "rejected"
    },
    clock,
    log,
    stopMs: stopTimeOf(settings),
  })
  let failing: string | null = null
  const recovery = createPeriodicTrigger(clock, RECOVER_EVERY_MS, async () => {
    try {
      const answers = await assistant.recover()
      if (answers > 0) log("assistant_answers_recovered", { answers })
      failing = null
    } catch (error) {
      const { code } = toFailure(error)
      if (failing !== code) log("assistant_answers_not_recovered", { code })
      failing = code
    }
  })
  async function end() {
    const late = new OperationError(OperationErrorCode.Timeout, "The recovery of answers did not stop in time")
    await Promise.all([within(clock, stopTimeOf(settings), recovery.stop(), late).catch(() => log("assistance_not_stopped")), assistant.close()])
  }
  let stopped: Promise<void> | null = null
  const assistance: PeriodicTrigger = {
    start: recovery.start,
    // Ends in bounded time and once for all, so that `serve` can stop it beside the runs and `close` again.
    stop: () => (stopped ??= end()),
  }
  return { ...assistance, assistant, handlers: createAssistantHandlers(assistant) }
}
