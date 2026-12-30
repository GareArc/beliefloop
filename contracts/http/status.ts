import { z } from "zod"
import { OperationErrorCode } from "../failure"
import { Text, Timestamp, type ValueOf } from "../primitives"
import { HttpMethod, operation } from "./operation"

// What the system is doing, from what it recorded. Owner: the status service. The texts of `describe` are part of the
// OpenAPI document.
//
// Two promises
// - Nothing is claimed that no record shows. A configured key is no working model, and an idle system has not proven that
//   everything agrees.
// - Whether a question waits for its private review is never told, and nothing here depends on it: no count, no state, no
//   time and no polling interval.

// - unconfigured: something that an operator has to provide is missing, or it was refused.
// - disabled: somebody switched it off on purpose.
// - paused: an Admin paused paid model calls. Everything that waits goes on once somebody resumes them.
// - waiting: there is work, and it has not started or waits for a time or for something else.
// - running: an attempt works on it now.
// - idle: nothing is left to do. It says nothing about whether anything was found.
// - degraded: it goes on, and some single inputs failed. Everything else is processed. A retry of those is due.
// - failed: the last attempt failed. An action or a retry is due.
// - unknown: nothing was recorded that would tell.
export const OperationalState = {
  Unconfigured: "unconfigured",
  Disabled: "disabled",
  Paused: "paused",
  Waiting: "waiting",
  Running: "running",
  Idle: "idle",
  Degraded: "degraded",
  Failed: "failed",
  Unknown: "unknown",
} as const
export type OperationalState = ValueOf<typeof OperationalState>

export const PaidCallsPauseKind = {
  AwaitingStart: "awaiting_start",
  AdminPaused: "admin_paused",
} as const
export type PaidCallsPauseKind = ValueOf<typeof PaidCallsPauseKind>

// Every reason belongs to exactly one state, so a screen that knows only the state is right too.
export const STATUS_REASONS = {
  ready: OperationalState.Idle,
  unreachable: OperationalState.Failed,
  not_prepared: OperationalState.Failed,

  model_key_missing: OperationalState.Unconfigured,
  model_rejected: OperationalState.Unconfigured,
  never_called: OperationalState.Unknown,
  not_called_since_restart: OperationalState.Unknown,
  not_called_since_change: OperationalState.Unknown,
  last_call_succeeded: OperationalState.Idle,
  last_call_failed: OperationalState.Failed,

  switched_on: OperationalState.Running,
  serving: OperationalState.Running,
  background_off: OperationalState.Disabled,
  switched_off: OperationalState.Disabled,
  paused: OperationalState.Paused,
  not_run_here: OperationalState.Unknown,

  nothing_added: OperationalState.Idle,
  repositories_disabled: OperationalState.Disabled,
  access_refused: OperationalState.Unconfigured,
  sync_failed: OperationalState.Failed,
  sync_due: OperationalState.Waiting,
  rate_limited: OperationalState.Waiting,

  working: OperationalState.Running,
  queued: OperationalState.Waiting,
  retry_scheduled: OperationalState.Waiting,
  repository_paused: OperationalState.Waiting,
  allowance_used: OperationalState.Waiting,
  some_failed: OperationalState.Degraded,
  last_task_failed: OperationalState.Failed,
  nothing_left: OperationalState.Idle,

  withheld: OperationalState.Unknown,
} as const satisfies Record<string, OperationalState>
export type StatusReason = keyof typeof STATUS_REASONS

export const NextActionCode = {
  SetModelKey: "set_model_key",
  CorrectModelConfiguration: "correct_model_configuration",
  StoreModelKey: "store_model_key",
  ChangeModelSettings: "change_model_settings",
  TurnOnBackgroundWork: "turn_on_background_work",
  RestoreMemoryDatabase: "restore_memory_database",
  SetGitHubToken: "set_github_token",
  AddDocument: "add_document",
  MarkGuidance: "mark_guidance",
  AddRepository: "add_repository",
  EnableRepository: "enable_repository",
  CheckRepository: "check_repository",
  CollectEarlierPullRequests: "collect_earlier_pull_requests",
  RetryDocuments: "retry_documents",
  RetryPullRequests: "retry_pull_requests",
  RetryConclusions: "retry_conclusions",
  ResumePaidCalls: "resume_paid_calls",
  SwitchOnInvestigation: "switch_on_investigation",
  Wait: "wait",
} as const
export type NextActionCode = ValueOf<typeof NextActionCode>

// - operator: whoever runs the server. It needs its settings and a restart, and no operation does it.
// - admin: a member with the role Admin.
// - member: every member.
// - nobody: it goes on by itself.
export const ActionBy = { Operator: "operator", Admin: "admin", Member: "member", Nobody: "nobody" } as const
export type ActionBy = ValueOf<typeof ActionBy>

// Names of operations of this contract.
export const HELPFUL_OPERATIONS = [
  "addDocument",
  "setDocument",
  "retryDocumentVersion",
  "addRepository",
  "setRepository",
  "checkRepository",
  "backfillRepository",
  "retryPullRequest",
  "retryResolution",
  "resumePaidCalls",
  "updateRuntimeSettings",
  "updateGitHubSettings",
  "setModelCredential",
  "updateModelSettings",
] as const
export type HelpfulOperation = (typeof HELPFUL_OPERATIONS)[number]

export const NextAction = z
  .strictObject({
    code: z
      .enum(NextActionCode)
      .describe(
        [
          "What helps, as a code to translate.",
          "`set_model_key`: give the server the key of the model in its environment and restart. Its log names the variable.",
          "`correct_model_configuration`: the provider refused the key, the account or the model. Correct it and restart.",
          "`store_model_key`: an Admin stores the key of the model. Nothing has to be restarted.",
          "`change_model_settings`: an Admin corrects the key, the address or the model. Nothing has to be restarted.",
          "The server names the first two only if it has no SETTINGS_ENCRYPTION_KEY, because then no Admin can change the models.",
          "`turn_on_background_work`: set BACKGROUND_WORK and restart.",
          "`restore_memory_database`: the search index is out of reach or not prepared. The server connects again by itself.",
          "`set_github_token`: private repositories need one. It applies at once, without a restart.",
          "`collect_earlier_pull_requests`: ask for a backfill.",
          "`resume_paid_calls`: an Admin paused all paid model calls, and an Admin can resume them.",
          "`switch_on_investigation`: an Admin switched it off in the settings.",
          "`wait`: nothing has to be done.",
        ].join(" "),
      ),
    by: z.enum(ActionBy).describe("Who can do it. `operator` runs the server and needs its settings. `nobody` means that it goes on by itself"),
    operation: z.enum(HELPFUL_OPERATIONS).nullable().describe("The operation of this API that does it, by its name. Null if none does"),
  })
  .describe("What can be done next")
export type NextAction = z.infer<typeof NextAction>

const Count = z.int().nonnegative()

export const WorkCounts = z
  .strictObject({
    waiting: Count.describe("Not started yet, or waiting for a retry"),
    retrying: Count.describe("How many of the waiting ones failed before and are tried again by themselves"),
    held: Count.describe("Pull requests that wait because their repository is disabled or paused. They do not count as waiting. Always 0 for documents and conclusions"),
    running: Count.describe("Being read by the model now"),
    admitted: Count.describe("Read to the end, with at least one Belief"),
    empty: Count.describe("Read to the end, and nothing in it was a Belief. That is a valid result"),
    failed: Count.describe("Ended without a result. Only a person tries them again"),
  })
  .describe("Everything of this kind, by where it stands. Nothing is counted twice, apart from `retrying`")
export type WorkCounts = z.infer<typeof WorkCounts>

const STATE_TEXT = "The shared vocabulary. Follows from `reason`"
const partOf = <const R extends StatusReason, S extends z.ZodRawShape>(reasons: readonly [R, ...R[]], meaning: string, more: S) =>
  z
    .strictObject({
      state: z.enum(OperationalState).describe(STATE_TEXT),
      reason: z.enum(reasons).describe("Why, as a code to translate. Each code belongs to exactly one state"),
      action: NextAction.nullable().describe("What helps now, or null if there is nothing to do"),
      ...more,
    })
    .describe(meaning)

const lastActivity = (meaning: string) => ({ lastActivityAt: Timestamp.nullable().describe(`${meaning}. Null if there was none`) })
const goesOn = { until: Timestamp.nullable().describe("When the server goes on by itself, if it waits for a time that it knows") }

const WORK_REASONS = ["nothing_added", "working", "paused", "model_key_missing", "model_rejected", "queued", "retry_scheduled", "some_failed", "nothing_left", "not_run_here"] as const
const WORK_TEXT = [
  "The first of these reasons that applies:",
  "`working`: at least one is being read now;",
  "`paused`: some wait, and none is read until an Admin resumes paid model calls;",
  "`model_key_missing` or `model_rejected`: some wait, and none is read until somebody corrects the model;",
  "`not_run_here`: some wait, and this server does not process them, as in a replay;",
  "`queued`: the next one starts within seconds;",
  "`retry_scheduled`: all that wait failed before and are tried again by themselves;",
].join(" ")

export const DocumentsStatus = partOf(
  WORK_REASONS,
  `Reading the versions of documents. ${WORK_TEXT} \`some_failed\`: the newest version of a document failed, and an Admin can retry it; \`nothing_added\`: there is no document; \`nothing_left\`: every version was read.`,
  { ...goesOn, ...lastActivity("When a version was last read to its end or failed"), counts: WorkCounts },
)
export const PullRequestsStatus = partOf(
  [...WORK_REASONS, "repository_paused", "repositories_disabled"],
  `Reading the pull requests that were found. ${WORK_TEXT} \`repository_paused\`: all that wait belong to a repository that rests, see \`github\`; \`some_failed\`: a pull request of an enabled repository failed, and an Admin can retry it; \`repositories_disabled\`: only pull requests of disabled repositories wait; \`nothing_added\`: none was found yet; \`nothing_left\`: all of them were read. Archived repositories are left out.`,
  { ...goesOn, ...lastActivity("When a pull request was last read to its end or failed"), counts: WorkCounts },
)
export const ConclusionsStatus = partOf(
  WORK_REASONS,
  `Reading the conclusions of resolved Tickets. ${WORK_TEXT} \`some_failed\`: every member can retry it at the Ticket; \`nothing_added\`: no Ticket was resolved yet; \`nothing_left\`: every conclusion was read.`,
  { ...goesOn, ...lastActivity("When a Ticket was last resolved"), counts: WorkCounts },
)

export const SystemStatus = z.strictObject({
  pollSeconds: z.int().positive().describe("When to ask again. Shorter while something runs or is about to start"),
  database: z
    .strictObject({
      core: partOf(["ready", "unreachable"], "The records themselves. Without them nearly every operation answers `unavailable`, this one included, so `unreachable` is hardly ever seen here", {}),
      memory: partOf(["ready", "unreachable", "not_prepared"], "The search index. Without it every operation still answers, and no investigation succeeds until it is back", {}),
    })
    .describe("Whether the storage answers now. `GET /readyz` is for the operator and stays separate"),
  model: partOf(
    ["paused", "model_key_missing", "model_rejected", "never_called", "not_called_since_restart", "not_called_since_change", "last_call_succeeded", "last_call_failed"],
    [
      "The language model. Nothing is called to find this out, so it only tells how the last recorded call ended.",
      "`paused`: an Admin paused all paid calls, whatever else is true;",
      "`model_key_missing`: the server has no key, and nothing that needs the model runs;",
      "`never_called`: a key is set, and nobody knows whether it works;",
      "`model_rejected`: the provider refused the key, the account or the model at the last call, or a role names a profile that does not exist any more or an address that the operator did not approve;",
      "`not_called_since_restart`: the same, but the server was started again since, and the key can be another one;",
      "`not_called_since_change`: the same, but an Admin changed the models since, and nobody has called one yet;",
      "`last_call_succeeded`: the next one can still fail;",
      "`last_call_failed`: in another way, see `lastCall.failureCode`.",
      "Calls for a private review are left out in every case.",
    ].join(" "),
    {
      isConfigured: z
        .boolean()
        .describe("Whether every shared role has a model, an approved address and a key. One that is missing or invalid stops only the roles that use it, see the other parts. It does not say that a key works"),
      providersWithoutKey: z.array(Text).describe("The providers whose key is missing, by their `name` in `getModelSettings`. An Admin stores a key with `setModelCredential`, see `action`"),
      pauseKind: z
        .enum(PaidCallsPauseKind)
        .nullable()
        .describe("Why paid model calls are paused when `reason` is `paused`: `awaiting_start` until an Admin authorizes the first usable model; `admin_paused` when an Admin paused them directly. Null when paid calls are not paused"),
      lastCall: z
        .strictObject({
          at: Timestamp,
          succeeded: z.boolean(),
          failureCode: z.enum(OperationErrorCode).nullable().describe("The normalized code of the failure, or null if it succeeded. What the provider answered is not told"),
        })
        .nullable()
        .describe("The last recorded call that ended, whoever made it. Null if there never was one"),
    },
  ),
  backgroundWork: partOf(
    ["switched_on", "background_off", "not_run_here"],
    "Whether this server looks for findings on its own. `switched_on` says that it looks for work all the time, and `investigation` whether there is any. `not_run_here`: the server answers and computes nothing, as in a replay",
    {
      mode: z
        .enum(["full", "reduced", "off", "unknown"])
        .describe("The setting BACKGROUND_WORK. `reduced` looks at less and costs less. `off` still reads documents, pull requests and conclusions"),
    },
  ),
  github: partOf(
    ["nothing_added", "repositories_disabled", "working", "access_refused", "rate_limited", "sync_failed", "sync_due", "nothing_left"],
    [
      "Reading GitHub for new pull requests, over all enabled repositories. The first of these reasons that applies:",
      "`nothing_added`: no repository was added; `repositories_disabled`: none is enabled; `working`: one is being read now;",
      "`access_refused`: GitHub does not know a repository or denies access; `rate_limited` `until`;",
      "`sync_failed`: the last read of a repository failed otherwise and is repeated; `sync_due`: one was never read, and that starts within seconds;",
      "`nothing_left`: all are read, and the next look is a matter of minutes.",
      "`GET /api/integrations/github/repositories` tells it for each of them",
    ].join(" "),
    {
      ...goesOn,
      ...lastActivity("When a repository was last read completely"),
      hasToken: z.boolean().describe("Whether the server has a token. It is optional: public repositories work without one, with a small rate limit"),
      repositories: z
        .strictObject({
          total: Count,
          enabled: Count,
          connected: Count.describe("Enabled, and GitHub let the server read it when it last asked"),
          refused: Count.describe("Enabled, and GitHub denies access or does not know it"),
          paused: Count.describe("Enabled, and nothing is read before a time, because the rate limit is used up or access was refused"),
          syncing: Count.describe("Being read now"),
        })
        .describe("Archived repositories are left out"),
    },
  ),
  documents: DocumentsStatus,
  pullRequests: PullRequestsStatus,
  conclusions: ConclusionsStatus,
  beliefs: z.strictObject({
    active: Count,
    retired: Count,
    ...lastActivity("When a Belief was last created or retired"),
  }),
  investigation: partOf(
    ["working", "background_off", "switched_off", "paused", "model_key_missing", "model_rejected", "queued", "retry_scheduled", "allowance_used", "not_run_here", "last_task_failed", "nothing_left"],
    [
      "Comparing new Beliefs with what is known. The first of these reasons that applies:",
      "`working` now; `background_off` by an operator; `switched_off` by an Admin, so new Beliefs wait; `paused`: an Admin paused paid model calls;",
      "`model_key_missing` or `model_rejected`: nothing starts until an operator corrects the model;",
      "`queued`: new Beliefs start within about half a minute; `retry_scheduled`: a task failed and is tried again;",
      "`allowance_used`: the limit per hour is reached, and the rest starts `until`; `not_run_here`: some wait, and this server does not investigate;",
      "`last_task_failed`: the last one ended without a result and is not tried again;",
      "`nothing_left`: everything was looked at.",
      "An idle investigation without a finding has not proven that everything agrees",
    ].join(" "),
    {
      ...goesOn,
      isConfigured: z.boolean().describe("Whether everything that an investigation calls has a model, an approved address and a key: the Investigator, the Skeptic, who checks every candidate, and the search. What only another role lacks does not count, see `model`. It does not say that a key works"),
      lastFinishedAt: Timestamp.nullable().describe("When the last investigation recorded its result, whatever it was. Null if none ever did"),
      counts: z.strictObject({
        waitingBeliefs: Count.describe("Beliefs that no investigation was started for yet"),
        waiting: Count.describe("Tasks that have not started or wait for a retry. One task looks at up to ten Beliefs"),
        retrying: Count.describe("How many of the waiting tasks failed before"),
        running: Count,
        completed: Count.describe("Ended with a recorded result. Whether something was found is in `GET /api/judgments`"),
        failed: Count.describe("Ended without a result. Nobody retries them"),
      }),
    },
  ),
  review: partOf(
    ["background_off", "paused", "model_key_missing", "withheld"],
    "The last check of a question before it is published. Apart from the three settings that stop every review, the reason is always `withheld`: whether a question waits, is reviewed, was dropped or failed is private on purpose. An empty Inbox therefore proves nothing",
    { lastPublishedAt: Timestamp.nullable().describe("When a finding was last published. Null if none ever was") },
  ),
})
export type SystemStatus = z.infer<typeof SystemStatus>

export const STATUS_OPERATIONS = {
  getStatus: operation({ method: HttpMethod.Get, path: "/api/status", summary: "What the system is doing. The same for every member. Reads records only and calls no model and no other service", response: SystemStatus }),
}
