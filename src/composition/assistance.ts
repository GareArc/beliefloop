import { ActorKind } from "../../contracts"
import { createAssistantHandlers } from "../application/assistant"
import { createAssistantStore } from "../infrastructure/postgres/assistant-store"
import { createAnswering, createAssistant, withoutContent } from "../modules/assistant"
import { createTraceRecorder } from "../modules/trace"
import { createPeriodicTrigger, type PeriodicTrigger } from "../runtime/periodic"
import { createRunner } from "../runtime/runner"
import { toFailure } from "./background"
import type { Cognition } from "./cognition"
import { stopTimeOf } from "./options"
import type { Foundation } from "./platform"

export type AssistanceParts = Pick<Foundation, "clock" | "log" | "settings" | "database" | "traces" | "memory" | "models" | "modelSettings" | "paidWork"> & Pick<Cognition, "interaction">

const RECOVER_EVERY_MS = 10_000

// The assistant that answers the questions of one member (#125). It gets the reads of the shared knowledge and of published
// Tickets, and nothing that writes to either.
export function createAssistance({ clock, log, settings, database, traces, memory, models, modelSettings, paidWork, interaction }: AssistanceParts) {
  const { graceMs } = settings
  const now = () => clock.now()
  const runner = createRunner({ clock, log, graceMs, recorderOf: run => withoutContent(createTraceRecorder({ store: traces, now }, run)) })
  const tickets = {
    search: async (text: string, limit: number) => (await interaction.list({ text, limit })).findings,
    async about(beliefs: Parameters<typeof interaction.citing>[0], limit: number) {
      const ids = await interaction.citing(beliefs)
      return ids.length > 0 ? (await interaction.list({ ids, limit })).findings : []
    },
  }
  const assistant = createAssistant({
    store: createAssistantStore(database),
    write: createAnswering({ read: memory.read, tickets, gateway: models.generation(ActorKind.Assistant) }),
    run: runner.run,
    paidWork,
    async modelProblem() {
      const own = (await modelSettings.readiness()).problems.filter(({ role }) => role === ActorKind.Assistant)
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
  const assistance: PeriodicTrigger = {
    start: recovery.start,
    async stop() {
      await Promise.all([recovery.stop(), assistant.close()])
    },
  }
  return { ...assistance, assistant, handlers: createAssistantHandlers(assistant) }
}
