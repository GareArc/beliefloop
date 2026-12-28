import { z } from "zod"
import { BeliefRef } from "../cognition/belief"
import { OperationErrorCode } from "../failure"
import { ProjectionStatus } from "../read"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { Access } from "./access"
import { EntityLink } from "./entity"
import { SyncReference } from "./github-diagnostics"
import { ApiErrorCode, HttpMethod, operation, pageOf, pageQuery } from "./operation"
import { changeOf, settingsMeta } from "./settings"
import { ActionBy, HELPFUL_OPERATIONS, NextAction, NextActionCode, OperationalState, STATUS_REASONS, type StatusReason } from "./status"

// The components and tasks of the server, and what an Admin can do to them. Owner: the runtime. The texts of `describe`
// are part of the OpenAPI document. What every member may know stands in `GET /api/status`.
//
// - A pause stops every paid model call of every process, whoever asked for it, and outlasts a restart. Only a person ends
//   it. A request that is on its way when the pause is acknowledged may finish.
// - People go on working during a pause. What they add, retry or resolve is accepted and waits.
// - The private review of a question is never told, here neither: no task, no count, no failure and no time.

const Count = z.int().nonnegative()

export const PaidCalls = z
  .strictObject({
    isPaused: z.boolean(),
    changedAt: Timestamp.nullable().describe("When it was last paused or resumed. Null if it never was"),
    changedBy: Id.nullable().describe("The member who did it"),
    reason: Text.nullable().describe("What the member gave as the reason of the pause. `waiting_for_start` if nobody asked for a pause, but the first usable model was set up: then an Admin starts the work with `resumePaidCalls`"),
  })
  .describe("Whether paid model calls are paused. It holds for every process of this deployment")
export type PaidCalls = z.infer<typeof PaidCalls>

export const RuntimeComponentKind = {
  Api: "api",
  Database: "database",
  MemoryProjection: "memory_projection",
  Collection: "collection",
  Documents: "documents",
  PullRequests: "pull_requests",
  Conclusions: "conclusions",
  Investigation: "investigation",
  Review: "review",
  Maintenance: "maintenance",
} as const
export type RuntimeComponentKind = ValueOf<typeof RuntimeComponentKind>

const COMPONENT_REASONS = Object.keys(STATUS_REASONS) as [StatusReason, ...StatusReason[]]

export const RuntimeComponent = z.strictObject({
  kind: z.enum(RuntimeComponentKind),
  state: z.enum(OperationalState).describe("Follows from `reason`. `paused`: an Admin paused paid model calls. `disabled`: switched off by the deployment or by an Admin"),
  reason: z.enum(COMPONENT_REASONS).describe("The same codes as in `GET /api/status`"),
  action: NextAction.nullable(),
  counts: z
    .strictObject({
      pending: Count.describe("Waits for its first attempt, for a retry or for something else"),
      running: Count,
      failed: Count.describe("Ended without a result"),
    })
    .nullable()
    .describe("Null if the component works off no tasks, or if telling would show something private"),
  lastSuccessAt: Timestamp.nullable().describe("Null if there was none, or if it is not recorded"),
  lastFailure: z
    .strictObject({ at: Timestamp.nullable().describe("Null if only the failure was recorded"), code: z.enum(OperationErrorCode) })
    .nullable()
    .describe("The last failure among the tasks that are not done, by its normalized code. Never what a provider answered"),
  nextRunAt: Timestamp.nullable().describe("When it goes on by itself, if that is known. Null also means at once, if something is queued"),
})
export type RuntimeComponent = z.infer<typeof RuntimeComponent>

export const BackgroundMode = { Full: "full", Reduced: "reduced", Off: "off", Unknown: "unknown" } as const
export type BackgroundMode = ValueOf<typeof BackgroundMode>
const Mode = z
  .enum(BackgroundMode)
  .describe("BACKGROUND_WORK of the deployment, the upper bound of everything that is set here. `reduced`: one role looks for findings, at most 20 Beliefs per hour, and nothing is looked at again without a reason. `off`: nothing looks for findings. `unknown`: this server does no work on its own, as in a replay")

export const RuntimeOverview = z.strictObject({
  pollSeconds: z.int().positive().describe("When to ask again"),
  startedAt: Timestamp.describe("When the process that answers was started"),
  backgroundWork: Mode,
  paidCalls: PaidCalls,
  components: z.array(RuntimeComponent).describe("Each component once, always in the same order"),
})
export type RuntimeOverview = z.infer<typeof RuntimeOverview>

export const RuntimeTaskKind = {
  Document: "document",
  PullRequest: "pull_request",
  Conclusion: "conclusion",
  Investigation: "investigation",
  Maintenance: "maintenance",
} as const
export type RuntimeTaskKind = ValueOf<typeof RuntimeTaskKind>
export const RuntimeTaskState = { Pending: "pending", Running: "running", Succeeded: "succeeded", Failed: "failed" } as const
export type RuntimeTaskState = ValueOf<typeof RuntimeTaskState>

const WAITING_REASONS = ["queued", "retry_scheduled", "paused", "model_key_missing", "model_rejected", "repository_paused", "repositories_disabled", "background_off", "switched_off", "not_run_here"] as const satisfies readonly StatusReason[]
export type WaitingReason = (typeof WAITING_REASONS)[number]

export const RuntimeTask = z.strictObject({
  id: Id.describe("Stable: the same record keeps it through every attempt and retry"),
  kind: z.enum(RuntimeTaskKind),
  state: z.enum(RuntimeTaskState).describe("`succeeded` says that it was done, and not that anything was found"),
  waitsFor: z.enum(WAITING_REASONS).nullable().describe("Why it does not run yet, in the words of `GET /api/status`. `queued`: it starts within seconds. Null unless it is pending"),
  title: Text.describe("What it is about, in words for a list"),
  createdAt: Timestamp.describe("When the document was added, the pull request was merged, the Ticket was resolved or the task was started"),
  finishedAt: Timestamp.nullable().describe("When it succeeded or failed. Null before, or if it is not recorded"),
  attempts: Count.describe("Since it came up or since a person last retried it. Neither a pause nor a wrong configuration counts"),
  nextAttemptAt: Timestamp.nullable().describe("When it may start. Null unless it is pending"),
  failure: z.strictObject({ code: z.enum(OperationErrorCode), message: Text, retryable: z.boolean() }).nullable().describe("How the last attempt failed. A pending one is tried again by itself"),
  retry: z
    .discriminatedUnion("operation", [
      z.strictObject({ operation: z.literal("retryDocumentVersion"), params: z.strictObject({ document: Text, version: z.int().positive() }) }),
      z.strictObject({ operation: z.literal("retryPullRequest"), params: z.strictObject({ owner: Text, name: Text, number: z.int().positive() }) }),
      z.strictObject({ operation: z.literal("retryResolution"), params: z.strictObject({ ticketId: Id }) }),
    ])
    .nullable()
    .describe("The operation that tries it again, with its path parameters. Null if there is nothing to retry. Investigations and maintenance have none: their limit of model calls holds for all attempts together"),
  document: z.strictObject({ name: Text, version: z.int().positive() }).nullable().describe("The document version that it reads, or whose guidance it checks"),
  pullRequest: z.strictObject({ repository: Text, number: z.int().positive() }).nullable(),
  ticketId: Id.nullable().describe("The Ticket whose conclusion it reads"),
  beliefs: z.array(BeliefRef).describe("The Beliefs that it investigates or checks"),
})
export type RuntimeTask = z.infer<typeof RuntimeTask>

// Why a task exists.
export const TaskOrigin = {
  DocumentAdded: "document_added",
  PullRequestMerged: "pull_request_merged",
  TicketResolved: "ticket_resolved",
  NewEvidence: "new_evidence",
  NewInference: "new_inference",
  Exploration: "exploration",
  GuidanceChanged: "guidance_changed",
  Sample: "sample",
  PremiseWithdrawn: "premise_withdrawn",
} as const
export type TaskOrigin = ValueOf<typeof TaskOrigin>

// How many attempts one answer holds at most.
export const SHOWN_ATTEMPTS = 50
export const TaskAttemptOutcome = { Running: "running", Completed: "completed", Failed: "failed", Cancelled: "cancelled", Unfinished: "unfinished" } as const
export type TaskAttemptOutcome = ValueOf<typeof TaskAttemptOutcome>
export const TaskAttempt = z.strictObject({
  number: z.int().positive().describe("Counts every recorded attempt from the first one on, also those that `task.attempts` leaves out"),
  runId: Id.describe("The run in the public trace"),
  startedAt: Timestamp,
  endedAt: Timestamp.nullable().describe("Null while it runs, and if no end was recorded"),
  durationMs: Count.nullable(),
  outcome: z.enum(TaskAttemptOutcome).describe("`cancelled`: a stop of the server or a pause of paid calls ended it, and the task goes on. `unfinished`: no end was recorded, because its process died"),
  failure: z.strictObject({ code: z.enum(OperationErrorCode), retryable: z.boolean() }).nullable().describe("The normalized code. Never what a provider answered"),
})
export type TaskAttempt = z.infer<typeof TaskAttempt>

// What a single task can need beside what helps a whole part.
const RecoveryCode = { ...NextActionCode, RestoreRepository: "restore_repository", SwitchOnMaintenance: "switch_on_maintenance" } as const
export const TaskRecovery = z.strictObject({
  code: z.enum(RecoveryCode).describe("The codes of `NextAction`. `restore_repository`: its repository is archived. `switch_on_maintenance`: checks are switched off in the settings, and `triggerWork` starts them once"),
  by: z.enum(ActionBy),
  operation: z.enum([...HELPFUL_OPERATIONS, "restoreRepository"]).nullable().describe("The operation that does it. Null if none does"),
  params: z.record(z.string(), z.union([Text, z.int()])).nullable().describe("Its path parameters. Null if it has none"),
})
export type TaskRecovery = z.infer<typeof TaskRecovery>

export const RuntimeTaskDetail = z.strictObject({
  task: RuntimeTask.describe("The same record as in the list"),
  origins: z.array(z.enum(TaskOrigin)).describe("Why it exists. An investigation can take Beliefs of several origins together. Empty if it is not recorded"),
  causes: z.array(Id).describe("The operations whose Beliefs an investigation looks at, as in `getJudgment`. Empty for every other kind"),
  attempts: z.strictObject({
    items: z.array(TaskAttempt).max(SHOWN_ATTEMPTS).describe("The last ones, in the order in which they started"),
    total: Count,
  }).describe("The attempts that asked, or were about to ask, a model. One that ended before, such as a pull request that GitHub did not give, shows only in `task.failure`"),
  recovery: z.array(TaskRecovery).describe("What lets it go on, the first thing first. `wait` means that it goes on by itself. Empty if it runs, if it is done, or if nothing can bring it back: an investigation or a check that failed has used up its limit of model calls"),
  foundBy: SyncReference.nullable().describe("The reading of the repository that found the pull request. Null for every other kind, and if that reading is no longer kept"),
  links: z.array(EntityLink).describe("The public records that it reads and that came of it: the document, the capture, Beliefs, the judgment and its published Tickets"),
})
export type RuntimeTaskDetail = z.infer<typeof RuntimeTaskDetail>

export const ScheduleKind = {
  Projection: "projection",
  Collection: "collection",
  Investigation: "investigation",
  Exploration: "exploration",
  Guidance: "guidance",
  Sample: "sample",
} as const
export type ScheduleKind = ValueOf<typeof ScheduleKind>

export const ScheduleEntry = z.strictObject({
  kind: z
    .enum(ScheduleKind)
    .describe("`projection`: the search index catches up. `collection`: each enabled repository is read. `investigation`: new Beliefs are looked for. `exploration`: a few Beliefs are investigated again. `guidance`: new versions of guidance are checked. `sample`: a few random Beliefs are checked"),
  everySeconds: z.number().positive().describe("The interval that applies now"),
  lastAt: Timestamp.nullable().describe("When it last did something. Null if it never did, or if it is not recorded"),
  nextAt: Timestamp.nullable().describe("Not before this time. Null if it is held up, or if it looks again with every interval"),
  heldBy: z.enum(COMPONENT_REASONS).nullable().describe("What keeps it from starting anything now, in the words of `GET /api/status`. Null if nothing does"),
})
export type ScheduleEntry = z.infer<typeof ScheduleEntry>

const Allowance = z.strictObject({ limit: Count, started: Count, left: Count })
export const RuntimeDiagnostics = z.strictObject({
  observedAt: Timestamp,
  index: z
    .strictObject({
      lastCommit: Count.describe("The number of the last commit of Beliefs. 0 if there is none"),
      projections: z.array(
        z.strictObject({
          projection: Text,
          status: z.enum(ProjectionStatus).describe("`not_ready`: it answers nothing now, because it is out of reach or not built yet. The component `memory_projection` of `getRuntime` says which. `memory.cluster` only adds to a search, stands in the memory of the server and is built again after each start"),
          indexedTo: Count.describe("The commit up to which it is complete. 0 also if nobody can tell"),
          behind: Count.describe("How many commits it does not cover yet"),
        }),
      ),
    })
    .describe("How far the search index follows what is recorded"),
  schedule: z.array(ScheduleEntry).describe("Each kind once, always in the same order"),
  allowance: z
    .strictObject({
      from: Timestamp,
      until: Timestamp.describe("When the next period begins"),
      beliefs: Allowance.describe("All Beliefs that start to be investigated. One that two roles look at counts twice"),
      inferred: Allowance.describe("Those among them that the system concluded itself or looks at again. `left` is never more than what is left in all"),
    })
    .describe("What the present period allows and what was used of it"),
  retries: z.strictObject({ attempts: z.int().positive(), firstDelaySeconds: z.number().nonnegative() }).describe("How often an investigation or a conclusion that fails is tried in all, and how long it waits before the second attempt. The wait doubles each time"),
})
export type RuntimeDiagnostics = z.infer<typeof RuntimeDiagnostics>

export const WorkKind = { Collection: "collection", Investigation: "investigation", Maintenance: "maintenance" } as const
export type WorkKind = ValueOf<typeof WorkKind>

export const TriggeredWork = z.strictObject({
  kind: z.enum(WorkKind),
  acceptedAt: Timestamp,
  started: Count.nullable().describe("How many repositories are read next, or how many investigations were started. 0 if nothing waits or if the limit of this hour is used up. Null for maintenance, which finds out by itself"),
})
export type TriggeredWork = z.infer<typeof TriggeredWork>

// At least one call for the answer and one for its repair.
const ModelCalls = z.int().min(2).max(20)
const Hours = z.int().min(1).max(168)
const Sample = z.int().min(1).max(50)
const perTask = (what: string) => ModelCalls.describe(`The most model calls of ${what}, over all its attempts. A task that has started keeps its limit`)

export const RuntimeSettingsValues = z
  .strictObject({
    collection: z
      .strictObject({ everyMinutes: z.int().min(1).max(1_440).describe("How often each enabled repository is read. Reading GitHub costs no model call. Each repository is switched on and off by itself") })
      .describe("Looking for new pull requests"),
    investigation: z
      .strictObject({
        isEnabled: z.boolean().describe("Whether new Beliefs are investigated by themselves. While it is off they wait. What has started goes on, and so do the private reviews"),
        beliefsPerHour: z.int().min(1).max(1_000).describe("The most Beliefs that start in one hour. A Belief that two roles look at counts twice. This is what bounds the cost"),
        inferredBeliefsPerHour: z.int().min(0).max(1_000).describe("How many of them may be conclusions of the system itself or be looked at again. The rest stays free for new evidence. At most `beliefsPerHour`"),
        modelCalls: perTask("one investigation of up to ten Beliefs"),
      })
      .describe("Comparing new Beliefs with what is known"),
    challenge: z
      .strictObject({ isEnabled: z.boolean().describe("Beliefs that come in while it is off are not challenged later"), modelCalls: perTask("one such investigation") })
      .describe("The second investigation of each new Belief, by the Skeptic. Off costs about half as much"),
    exploration: z
      .strictObject({ isEnabled: z.boolean(), everyHours: Hours, beliefs: Sample.describe("How many at a time") })
      .describe("Investigating a few Beliefs again that were investigated longest ago. It counts for the limits per hour"),
    review: z.strictObject({ modelCalls: perTask("one review") }).describe("The last check of a question. It cannot be switched off, because no question is published without it"),
    maintenance: z
      .strictObject({
        checksGuidance: z.boolean().describe("Whether a new version of guidance is checked against what is known by itself. While it is off, the versions wait"),
        takesSamples: z.boolean().describe("Whether a few random Beliefs are checked in every period"),
        everyHours: Hours.describe("The length of that period"),
        beliefs: Sample.describe("How many Beliefs each sample takes"),
        modelCalls: perTask("the check of one Belief"),
      })
      .describe("Checking whether what is known still holds"),
  })
  .refine(({ investigation }) => investigation.inferredBeliefsPerHour <= investigation.beliefsPerHour, {
    path: ["investigation", "inferredBeliefsPerHour"],
    message: "must not be more than beliefsPerHour",
  })
export type RuntimeSettingsValues = z.infer<typeof RuntimeSettingsValues>

export const RuntimeSettings = z.strictObject({
  ...settingsMeta,
  values: RuntimeSettingsValues.describe("What was set, or the defaults"),
  defaults: RuntimeSettingsValues.describe("What a reset brings back"),
  backgroundWork: Mode,
  effective: RuntimeSettingsValues.describe("What applies now. It differs from `values` where BACKGROUND_WORK allows less. A pause of paid calls does not show here"),
})
export type RuntimeSettings = z.infer<typeof RuntimeSettings>

const PATH = "/api/runtime"
const SETTINGS_PATH = "/api/settings/runtime"

// The reason of a pause that the first usable model brings. Nobody confirmed yet that its work may be paid.
export const WAITING_FOR_START = "waiting_for_start"

export const RUNTIME_OPERATIONS = {
  getRuntime: operation({ method: HttpMethod.Get, path: PATH, access: Access.Admin, summary: "Every component of the server with its state, its counts and its last failure, and whether paid model calls are paused. It reads records only and calls no model and no other service", response: RuntimeOverview }),
  listTasks: operation({
    method: HttpMethod.Get,
    path: `${PATH}/tasks`,
    access: Access.Admin,
    summary: "What waits, runs, failed or was done, over all kinds of work, the last created first. Private reviews are left out and not counted. Tasks of archived repositories are left out too",
    query: { state: z.enum(RuntimeTaskState).optional(), kind: z.enum(RuntimeTaskKind).optional(), ...pageQuery },
    response: pageOf(RuntimeTask).extend({ counts: z.record(z.enum(RuntimeTaskState), Count).describe("Of the asked kind, or of all kinds, whatever `state` says") }),
  }),
  getTask: operation({
    method: HttpMethod.Get,
    path: `${PATH}/tasks/:taskId`,
    access: Access.Admin,
    summary: "One task with why it exists, its recorded attempts, what holds it up and what lets it go on. The ID holds slashes, so encode it as one path segment. A task of an archived repository still opens. `not_found` for an ID that is unknown, and for private work in the same words",
    params: { taskId: Id },
    response: RuntimeTaskDetail,
  }),
  getRuntimeDiagnostics: operation({ method: HttpMethod.Get, path: `${PATH}/diagnostics`, access: Access.Admin, summary: "How far the search index follows the commits, what the server does next and when, and what this hour still allows. It reads records only and calls no model and no other service", response: RuntimeDiagnostics }),
  pausePaidCalls: operation({
    method: HttpMethod.Post,
    path: `${PATH}/paid-calls/pause`,
    access: Access.Admin,
    summary: "Pauses every paid model call. Once this answers, no process starts another one. Calls that are on their way may finish, and everything else waits until somebody resumes. A restart or new model settings do not end it. The first usable model begins one too, so that a key alone spends nothing. Asking again changes nothing and keeps the first reason",
    body: z.strictObject({ reason: z.string().trim().min(1).max(500).optional().describe("Every Admin can read it") }),
    response: PaidCalls,
  }),
  resumePaidCalls: operation({
    method: HttpMethod.Post,
    path: `${PATH}/paid-calls/resume`,
    access: Access.Admin,
    summary: "Ends the pause. What waited goes on by itself, each task where it stood. Asking again changes nothing",
    body: z.strictObject({}),
    response: PaidCalls,
  }),
  triggerWork: operation({
    method: HttpMethod.Post,
    path: `${PATH}/work`,
    access: Access.Admin,
    errors: [ApiErrorCode.Conflict],
    summary: "Starts one kind of work now and does not wait for it. It also starts what is switched off in the settings, and keeps to every limit. `conflict` says what is in the way: a pause of paid calls, a missing or refused model configuration, or BACKGROUND_WORK. Collection costs no model call, so a pause does not stop it",
    body: z.strictObject({ kind: z.enum(WorkKind) }),
    response: TriggeredWork,
  }),
  getRuntimeSettings: operation({ method: HttpMethod.Get, path: SETTINGS_PATH, access: Access.Admin, summary: "How often the server works on its own, and within which limits", response: RuntimeSettings }),
  updateRuntimeSettings: operation({
    method: HttpMethod.Put,
    path: SETTINGS_PATH,
    access: Access.Admin,
    errors: [ApiErrorCode.Conflict],
    summary: "Replaces these settings. The next decision of every process uses them, without a restart. `conflict` if somebody was faster",
    body: changeOf({ values: RuntimeSettingsValues }),
    response: RuntimeSettings,
  }),
  resetRuntimeSettings: operation({
    method: HttpMethod.Post,
    path: `${SETTINGS_PATH}/reset`,
    access: Access.Admin,
    errors: [ApiErrorCode.Conflict],
    summary: "Brings back the defaults of the product. `conflict` if somebody was faster",
    body: changeOf({}),
    response: RuntimeSettings,
  }),
}
