import { ANALYTICS_OPERATIONS } from "./analytics"
import { ASSISTANT_OPERATIONS } from "./assistant"
import { AUDIT_OPERATIONS } from "./audit"
import { CAPABILITY_OPERATIONS } from "./capabilities"
import { DISCOVERY_OPERATIONS } from "./discovery"
import { EVIDENCE_OPERATIONS } from "./evidence"
import { EXPLORER_OPERATIONS } from "./explorer"
import { GITHUB_DIAGNOSTICS_OPERATIONS } from "./github-diagnostics"
import { GITHUB_SETTINGS_OPERATIONS } from "./github-settings"
import { INGESTION_PROGRESS_OPERATIONS } from "./ingestion-progress"
import { INTAKE_OPERATIONS } from "./intake"
import { MATERIAL_OPERATIONS } from "./materials"
import { MEMBER_OPERATIONS } from "./members"
import { MODEL_OPERATIONS } from "./models"
import { NOTIFICATION_OPERATIONS } from "./notifications"
import { ORGANIZATION_OPERATIONS } from "./organization"
import { RUNTIME_OPERATIONS } from "./runtime"
import { SETTINGS_OPERATIONS } from "./settings"
import { SESSION_OPERATIONS } from "./sessions"
import { SETUP_OPERATIONS } from "./setup"
import { SIGN_IN_OPERATIONS } from "./sign-in-settings"
import { STATUS_OPERATIONS } from "./status"
import { TOPIC_OPERATIONS } from "./topics"
import { WORKSPACE_OPERATIONS } from "./workspace"

export * from "./access"
export * from "./operation"
export * from "./auth"
export * from "./members"
export * from "./sessions"
export * from "./settings"
export * from "./audit"
export * from "./setup"
export * from "./status"
export * from "./workspace"
export * from "./evidence"
export * from "./topics"
export * from "./entity"
export * from "./intake"
export * from "./materials"
export * from "./ingestion-progress"
export * from "./github-settings"
export * from "./github-diagnostics"
export * from "./organization"
export * from "./sign-in-settings"
export * from "./models"
export * from "./runtime"
export * from "./explorer"
export * from "./analytics"
export * from "./discovery"
export * from "./assistant"
export * from "./notifications"
export * from "./capabilities"

export const API_OPERATIONS = {
  ...WORKSPACE_OPERATIONS,
  ...MEMBER_OPERATIONS,
  ...SESSION_OPERATIONS,
  ...SETUP_OPERATIONS,
  ...SETTINGS_OPERATIONS,
  ...AUDIT_OPERATIONS,
  ...STATUS_OPERATIONS,
  ...CAPABILITY_OPERATIONS,
  ...EVIDENCE_OPERATIONS,
  ...TOPIC_OPERATIONS,
  ...INTAKE_OPERATIONS,
  ...MATERIAL_OPERATIONS,
  ...INGESTION_PROGRESS_OPERATIONS,
  ...GITHUB_SETTINGS_OPERATIONS,
  ...GITHUB_DIAGNOSTICS_OPERATIONS,
  ...ORGANIZATION_OPERATIONS,
  ...SIGN_IN_OPERATIONS,
  ...MODEL_OPERATIONS,
  ...RUNTIME_OPERATIONS,
  ...EXPLORER_OPERATIONS,
  ...ANALYTICS_OPERATIONS,
  ...DISCOVERY_OPERATIONS,
  ...ASSISTANT_OPERATIONS,
  ...NOTIFICATION_OPERATIONS,
}
export type ApiOperations = typeof API_OPERATIONS
