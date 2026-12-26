import { z } from "zod"
import { Id, Timestamp, type ValueOf } from "../primitives"
import { Access } from "./access"
import { ApiErrorCode, HttpMethod, operation } from "./operation"
import { NextAction, WorkCounts } from "./status"

// The shared one-time setup of the workspace and the personal welcome of each member. Owner: the setup service. The texts
// of `describe` are part of the OpenAPI document.
//
// Completing the setup records that an Admin finished it. It says nothing about how good or complete the knowledge is. A
// document with the team's rules helps most, so it is the first step. It can be skipped and added at any time later.
//
// Only two things are stored: that and by whom the shared setup was completed, and when each member acknowledged the
// welcome. Everything else follows from the records at the moment of the request. The two are independent: a member can
// acknowledge the welcome before the setup is done, and nothing that a member does changes the setup.

export const SetupStepId = {
  Guidance: "guidance",
  Repository: "repository",
  Ingestion: "ingestion",
  Knowledge: "knowledge",
} as const
export type SetupStepId = ValueOf<typeof SetupStepId>

// - open: nothing happened yet.
// - in_progress: the server works on it or will by itself.
// - blocked: it cannot go on before somebody acts.
// - done: what the step is about is there.
export const SetupStepState = { Open: "open", InProgress: "in_progress", Blocked: "blocked", Done: "done" } as const
export type SetupStepState = ValueOf<typeof SetupStepState>

// Why the caller cannot complete the setup now.
export const CompletionBlock = { Completed: "completed", NotAdmin: "not_admin", NoInput: "no_input" } as const
export type CompletionBlock = ValueOf<typeof CompletionBlock>

const Count = z.int().nonnegative()
const stepOf = <S extends z.ZodRawShape>(meaning: string, facts: S) =>
  z
    .strictObject({
      state: z
        .enum(SetupStepState)
        .describe("`open`: nothing happened yet. `in_progress`: the server works on it, and nobody has to act. `blocked`: somebody has to act first, see `needs`. `done`: it is there"),
      needs: z.array(NextAction).describe("What helps, the best first. Each one is an alternative. Empty if the step is done or goes on by itself"),
      ...facts,
    })
    .describe(meaning)

export const WorkspaceSetup = z.strictObject({
  completedAt: Timestamp.nullable().describe("Null until an Admin completed the shared setup. It is a recorded action of a person and no judgment about the knowledge. Once set it stays: no new member, no restart and no later change of a source resets it"),
  completedBy: Id.nullable().describe("The member who completed it. `GET /api/members` has the name"),
  steps: z
    .strictObject({
      guidance: stepOf("A document that says what the team agreed on. Recommended and optional: later findings are only as good as the rules that they can be compared with, and it can be added at any time after the setup. Done once one was submitted and is marked as team guidance, also while it still waits to be read", {
        documents: Count.describe("All documents, whether they are guidance or not"),
        guidanceDocuments: Count,
      }),
      repository: stepOf("A GitHub repository. Done while one is enabled and GitHub let the server read it", {
        repositories: Count.describe("All that were added and are not archived"),
        connected: Count.describe("Enabled and readable"),
      }),
      ingestion: stepOf("Reading what was handed in. Done once something was read to its end, also if it held no Belief. The counts go on after that", {
        documents: WorkCounts,
        pullRequests: WorkCounts,
      }),
      knowledge: stepOf("The first Beliefs. Done once there are any", { activeBeliefs: Count, retiredBeliefs: Count }),
    })
    .describe("In the order in which a screen shows them. They are computed for every request, so a finished one can open again, for example if every repository is disabled. That does not undo a completed setup"),
  outstanding: z.array(z.enum(SetupStepId)).describe("The steps that are not done, in the same order. It can still name some after the setup was completed, because no step has to be done for that"),
  canComplete: z.boolean().describe("Whether `POST /api/setup/completion` would complete it now for the caller"),
  completionBlock: z
    .enum(CompletionBlock)
    .nullable()
    .describe("Why not, or null if the caller can. `completed`: it is done already. `not_admin`: only an Admin can. `no_input`: there is no document, no connected repository and no Belief yet"),
})
export type WorkspaceSetup = z.infer<typeof WorkspaceSetup>

export const ProfileField = { Title: "title" } as const
export type ProfileField = ValueOf<typeof ProfileField>

export const Onboarding = z.strictObject({
  acknowledgedAt: Timestamp.nullable().describe("When this member acknowledged the personal welcome. Null until then"),
  isFirstVisit: z.boolean().describe("Whether to show the welcome: true until it is acknowledged, whatever the member did before"),
  isProfileComplete: z.boolean().describe("Whether nothing in `missingProfileFields` is left. It is a hint, and nothing depends on it"),
  missingProfileFields: z.array(z.enum(ProfileField)).describe("What the member can still add with `PATCH /api/me`. The name is never missing, because Google gives one"),
})
export type Onboarding = z.infer<typeof Onboarding>

export const SETUP_OPERATIONS = {
  getSetup: operation({ method: HttpMethod.Get, path: "/api/setup", summary: "How far the shared setup of the workspace got, and what helps next. For every member", response: WorkspaceSetup }),
  completeSetup: operation({
    method: HttpMethod.Post,
    path: "/api/setup/completion",
    summary: "Marks the shared setup as done, once for everybody. It needs one input: a document, a repository that is enabled and readable, or an existing Belief. Otherwise it is a `conflict`. No step has to be done, so it can be completed without guidance, before anything was read and without any Belief. It says nothing about the quality of the knowledge. Again, or by two Admins at once, the first completion stands and is the answer",
    access: Access.Admin,
    errors: [ApiErrorCode.Conflict],
    body: z.strictObject({}),
    response: WorkspaceSetup,
  }),
  getOnboarding: operation({ method: HttpMethod.Get, path: "/api/me/onboarding", summary: "The personal welcome of the member. Independent of the shared setup and of every other member", response: Onboarding }),
  acknowledgeOnboarding: operation({
    method: HttpMethod.Post,
    path: "/api/me/onboarding/acknowledgement",
    summary: "Records that the member has seen the welcome. It needs neither a complete profile nor a completed setup. Again, it changes nothing",
    body: z.strictObject({}),
    response: Onboarding,
  }),
}
