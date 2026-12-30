import { ApiError, ApiErrorCode, type Handlers, type PaidCalls, PaidCallsPauseKind, type RUNTIME_OPERATIONS, type RuntimeSettings, type STATUS_OPERATIONS, WAITING_FOR_START } from "@beliefloop/contracts/http"
import { countTasks, detailOfTask, EXAMPLES, pausedTasks, RUNTIME_FIXTURE } from "@beliefloop/contracts/http/examples"

type FixtureRuntime = Handlers<typeof RUNTIME_OPERATIONS> & Handlers<typeof STATUS_OPERATIONS>

const conflict = (message: string) => new ApiError(ApiErrorCode.Conflict, message)

// The background work of the examples. A pause shows in every answer about it until somebody resumes, and the settings
// keep what was stored. Nothing really runs.
export function createFixtureRuntime(now: () => number): FixtureRuntime {
  const stamp = () => new Date(now()).toISOString()
  const defaults = EXAMPLES.getRuntimeSettings.response
  let paidCalls: PaidCalls = EXAMPLES.getRuntime.response.paidCalls
  let settings: RuntimeSettings = defaults

  function store({ expectedVersion, validateOnly }: { expectedVersion: number; validateOnly: boolean }, values: RuntimeSettings["values"], memberId: string): RuntimeSettings {
    if (expectedVersion !== settings.version) throw conflict("Somebody changed these settings meanwhile. Read them again")
    if (validateOnly) return { ...settings, values, effective: values }
    settings = { ...settings, version: settings.version + 1, origin: "stored", updatedAt: stamp(), updatedBy: memberId, values, effective: values }
    return settings
  }
  function setPaused(isPaused: boolean, memberId: string, reason: string | null): PaidCalls {
    if (paidCalls.isPaused !== isPaused) paidCalls = { isPaused, changedAt: stamp(), changedBy: memberId, reason }
    return paidCalls
  }
  const tasks = () => (paidCalls.isPaused ? pausedTasks(EXAMPLES.listTasks.response.items) : EXAMPLES.listTasks.response.items)

  return {
    async getStatus() {
      const { response } = EXAMPLES.getStatus
      if (!paidCalls.isPaused) return response
      const paused = { state: "paused" as const, reason: "paused" as const, action: { code: "resume_paid_calls" as const, by: "admin" as const, operation: "resumePaidCalls" as const } }
      const pauseKind = paidCalls.reason === WAITING_FOR_START ? PaidCallsPauseKind.AwaitingStart : PaidCallsPauseKind.AdminPaused
      const { counts } = response.investigation
      return {
        ...response,
        pollSeconds: 15,
        model: { ...response.model, ...paused, pauseKind },
        investigation: { ...response.investigation, ...paused, counts: { ...counts, waiting: counts.waiting + counts.running, running: 0 } },
        review: { ...response.review, ...paused },
      }
    },
    getRuntime: async () => ({ ...(paidCalls.isPaused ? RUNTIME_FIXTURE.paused : EXAMPLES.getRuntime.response), paidCalls }),
    async getTask({ params: { taskId } }) {
      const task = tasks().find(({ id }) => id === taskId)
      if (!task) throw new ApiError(ApiErrorCode.NotFound, "There is no such task")
      return detailOfTask(task)
    },
    getRuntimeDiagnostics: async () => (paidCalls.isPaused ? RUNTIME_FIXTURE.pausedDiagnostics : EXAMPLES.getRuntimeDiagnostics.response),
    async listTasks({ query: { kind, state, limit, offset } }) {
      const asked = tasks().filter(task => kind === undefined || task.kind === kind)
      const matching = asked.filter(task => state === undefined || task.state === state)
      return { items: matching.slice(offset, offset + limit), total: matching.length, limit, offset, counts: countTasks(asked) }
    },
    pausePaidCalls: async ({ principal, body }) => setPaused(true, principal.memberId, body.reason ?? null),
    resumePaidCalls: async ({ principal }) => setPaused(false, principal.memberId, null),
    async triggerWork({ body: { kind } }) {
      if (paidCalls.isPaused && kind !== "collection") throw conflict("Paid model calls are paused. Resume them first")
      return { kind, acceptedAt: stamp(), started: kind === "collection" ? 1 : kind === "investigation" ? 0 : null }
    },
    getRuntimeSettings: async () => settings,
    updateRuntimeSettings: async ({ principal, body }) => store(body, body.values, principal.memberId),
    resetRuntimeSettings: async ({ principal, body }) => store(body, defaults.values, principal.memberId),
  }
}
