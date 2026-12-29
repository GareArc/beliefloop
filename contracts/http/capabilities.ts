import { z } from "zod"
import { Text, type ValueOf } from "../primitives"
import { isAllowed, type Principal } from "./access"
import { ANALYTICS_OPERATIONS } from "./analytics"
import { ASSISTANT_OPERATIONS } from "./assistant"
import { DISCOVERY_OPERATIONS } from "./discovery"
import { EVIDENCE_OPERATIONS } from "./evidence"
import { EXPLORER_OPERATIONS } from "./explorer"
import { AUDIT_OPERATIONS } from "./audit"
import { GITHUB_DIAGNOSTICS_OPERATIONS } from "./github-diagnostics"
import { GITHUB_SETTINGS_OPERATIONS } from "./github-settings"
import { INGESTION_PROGRESS_OPERATIONS } from "./ingestion-progress"
import { INTAKE_OPERATIONS } from "./intake"
import { MATERIAL_OPERATIONS } from "./materials"
import { MEMBER_OPERATIONS } from "./members"
import { MODEL_OPERATIONS } from "./models"
import { NOTIFICATION_OPERATIONS } from "./notifications"
import { HttpMethod, ImplementationStatus, operation, type Operations } from "./operation"
import { ORGANIZATION_OPERATIONS } from "./organization"
import { RUNTIME_OPERATIONS } from "./runtime"
import { SETTINGS_OPERATIONS } from "./settings"
import { SESSION_OPERATIONS } from "./sessions"
import { SETUP_OPERATIONS } from "./setup"
import { SIGN_IN_OPERATIONS } from "./sign-in-settings"
import { NextAction, OperationalState, STATUS_REASONS, type StatusReason, STATUS_OPERATIONS, type SystemStatus } from "./status"
import { TOPIC_OPERATIONS } from "./topics"
import { WORKSPACE_OPERATIONS } from "./workspace"

// What a screen can offer to this member now, feature by feature. It decides nothing: every operation checks for itself,
// and a stale answer here opens no door. Everything follows from the table of operations, the role and `GET /api/status`,
// so nothing is maintained twice. Details stand with their owners: `GET /api/status`, `GET /api/integrations/capabilities`
// and the settings.

const below = <T extends Operations>(operations: T, prefix: string): Operations => Object.fromEntries(Object.entries(operations).filter(([, { path }]) => path.startsWith(prefix)))
const without = <T extends Operations>(operations: T, ...others: Operations[]): Operations => Object.fromEntries(Object.entries(operations).filter(([name]) => !others.some(other => name in other)))

const DOCUMENT_OPERATIONS = below(INTAKE_OPERATIONS, "/api/documents")
const JUDGMENT_OPERATIONS = below(EVIDENCE_OPERATIONS, "/api/judgments")
const SEARCH_OPERATIONS = below(EVIDENCE_OPERATIONS, "/api/search")

// Every operation belongs to exactly one feature. A test keeps to that.
export const FEATURES = {
  findings: WORKSPACE_OPERATIONS,
  evidence: without(EVIDENCE_OPERATIONS, JUDGMENT_OPERATIONS, SEARCH_OPERATIONS),
  investigation: JUDGMENT_OPERATIONS,
  topics: TOPIC_OPERATIONS,
  explorer: EXPLORER_OPERATIONS,
  search: { ...SEARCH_OPERATIONS, ...DISCOVERY_OPERATIONS },
  analytics: ANALYTICS_OPERATIONS,
  documents: { ...DOCUMENT_OPERATIONS, ...MATERIAL_OPERATIONS },
  github: { ...without(INTAKE_OPERATIONS, DOCUMENT_OPERATIONS), ...GITHUB_SETTINGS_OPERATIONS, ...GITHUB_DIAGNOSTICS_OPERATIONS },
  members: { ...MEMBER_OPERATIONS, ...SESSION_OPERATIONS },
  organization: ORGANIZATION_OPERATIONS,
  setup: SETUP_OPERATIONS,
  sign_in: SIGN_IN_OPERATIONS,
  models: MODEL_OPERATIONS,
  runtime: RUNTIME_OPERATIONS,
  settings: { ...SETTINGS_OPERATIONS, ...AUDIT_OPERATIONS },
  status: { ...STATUS_OPERATIONS, ...INGESTION_PROGRESS_OPERATIONS },
  assistant: ASSISTANT_OPERATIONS,
  notifications: NOTIFICATION_OPERATIONS,
} as const satisfies Record<string, Operations>
export type FeatureId = keyof typeof FEATURES

export const Extent = { All: "all", Some: "some", None: "none" } as const
export type Extent = ValueOf<typeof Extent>

export const FeatureView = z.strictObject({
  id: z.enum(Object.keys(FEATURES) as [FeatureId, ...FeatureId[]]),
  supported: z.enum(Extent).describe("How many of its operations this build implements. A live server answers the others with 501, and `plannedOperations` names them"),
  plannedOperations: z.array(Text).describe("The names of the operations that are agreed on and not built yet"),
  permitted: z.enum(Extent).describe("How many of its operations the role of the caller may call. `some` usually means read and not administer. Whether an operation needs an Admin stands in the OpenAPI document"),
  configured: z.boolean().describe("Whether nothing has to be set up before it is of use. False without a document, a repository or a key of a model. It does not say that a key works"),
  state: z.enum(OperationalState).nullable().describe("The shared vocabulary, from the same moment as `reason`. Null if nothing of it is built"),
  reason: z.enum(Object.keys(STATUS_REASONS) as [StatusReason, ...StatusReason[]]).nullable().describe("The same code as in `GET /api/status`. It names no account, no key and no address. Null if nothing of it is built"),
  action: NextAction.nullable().describe("What helps now, or null if there is nothing to do"),
})
export type FeatureView = z.infer<typeof FeatureView>

export const Capabilities = z.strictObject({ features: z.array(FeatureView).describe("Every feature of the product, also those that the caller may not use") })
export type Capabilities = z.infer<typeof Capabilities>

type Part = Pick<FeatureView, "state" | "reason" | "action">
export type FeaturePart = { part: Part; configured: boolean }
// What a feature depends on beside the records themselves.
const DEPENDS: Partial<Record<FeatureId, (status: SystemStatus) => FeaturePart>> = {
  investigation: status => ({ part: status.investigation, configured: status.investigation.isConfigured && status.backgroundWork.reason !== "background_off" }),
  models: ({ model }) => ({ part: model, configured: model.isConfigured }),
  documents: ({ documents }) => ({ part: documents, configured: documents.reason !== "nothing_added" }),
  github: ({ github }) => ({ part: github, configured: github.repositories.total > 0 }),
}

function extentOf<T>(items: T[], isIn: (item: T) => boolean): Extent {
  const count = items.filter(isIn).length
  return count === 0 ? Extent.None : count === items.length ? Extent.All : Extent.Some
}

// `known` is what a feature depends on beside the status, which is about the shared work.
export function capabilitiesOf(status: SystemStatus, principal: Pick<Principal, "role">, known: Partial<Record<FeatureId, FeaturePart>> = {}): Capabilities {
  const features = (Object.keys(FEATURES) as FeatureId[]).map((id): FeatureView => {
    const operations = Object.entries(FEATURES[id] as Operations)
    const supported = extentOf(operations, ([, { status }]) => status === ImplementationStatus.Implemented)
    const { part, configured } = known[id] ?? DEPENDS[id]?.(status) ?? { part: status.database.core, configured: true }
    const { state, reason, action } = supported === Extent.None ? { state: null, reason: null, action: null } : part
    return {
      id,
      supported,
      plannedOperations: operations.flatMap(([name, { status }]) => (status === ImplementationStatus.Planned ? [name] : [])),
      permitted: extentOf(operations, ([, { access }]) => isAllowed(principal, access)),
      configured,
      state,
      reason,
      action,
    }
  })
  return { features }
}

export const CAPABILITY_OPERATIONS = {
  getCapabilities: operation({ method: HttpMethod.Get, path: "/api/capabilities", summary: "What each feature offers to the caller now: whether it is built, set up, permitted and at work", response: Capabilities }),
}
