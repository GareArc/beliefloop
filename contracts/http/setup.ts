import { z } from "zod"
import { Timestamp, type ValueOf } from "../primitives"
import { Access } from "./access"
import { ApiErrorCode, HttpMethod, operation } from "./operation"

// The shared one-time setup of the workspace and the personal welcome of each member. Owner: the setup service.

export const SetupStepId = {
  Guidance: "guidance",
  Repository: "repository",
  Ingestion: "ingestion",
  Knowledge: "knowledge",
} as const
export type SetupStepId = ValueOf<typeof SetupStepId>

export const WorkspaceSetup = z.strictObject({
  // Once set it stays. No sign-in and no later change of a source resets it.
  completedAt: Timestamp.nullable(),
})
export type WorkspaceSetup = z.infer<typeof WorkspaceSetup>

export const Onboarding = z.strictObject({
  // Null until this member acknowledged the welcome. Personal, and independent of the setup of the workspace.
  acknowledgedAt: Timestamp.nullable(),
})
export type Onboarding = z.infer<typeof Onboarding>

export const SETUP_OPERATIONS = {
  getSetup: operation({ method: HttpMethod.Get, path: "/api/setup", summary: "How far the shared setup of the workspace got", response: WorkspaceSetup }),
  completeSetup: operation({
    method: HttpMethod.Post,
    path: "/api/setup/completion",
    summary: "Marks the shared setup as done, once for everybody. Again, it changes nothing",
    access: Access.Admin,
    errors: [ApiErrorCode.Conflict],
    body: z.strictObject({}),
    response: WorkspaceSetup,
  }),
  getOnboarding: operation({ method: HttpMethod.Get, path: "/api/me/onboarding", summary: "The personal welcome of the member", response: Onboarding }),
  acknowledgeOnboarding: operation({
    method: HttpMethod.Post,
    path: "/api/me/onboarding/acknowledgement",
    summary: "Records that the member has seen the welcome. Again, it changes nothing",
    body: z.strictObject({}),
    response: Onboarding,
  }),
}
