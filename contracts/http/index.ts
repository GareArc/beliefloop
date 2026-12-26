import { EVIDENCE_OPERATIONS } from "./evidence"
import { INTAKE_OPERATIONS } from "./intake"
import { MEMBER_OPERATIONS } from "./members"
import { SETUP_OPERATIONS } from "./setup"
import { STATUS_OPERATIONS } from "./status"
import { TOPIC_OPERATIONS } from "./topics"
import { WORKSPACE_OPERATIONS } from "./workspace"

export * from "./access"
export * from "./operation"
export * from "./auth"
export * from "./members"
export * from "./setup"
export * from "./status"
export * from "./workspace"
export * from "./evidence"
export * from "./topics"
export * from "./intake"

export const API_OPERATIONS = { ...WORKSPACE_OPERATIONS, ...MEMBER_OPERATIONS, ...SETUP_OPERATIONS, ...STATUS_OPERATIONS, ...EVIDENCE_OPERATIONS, ...TOPIC_OPERATIONS, ...INTAKE_OPERATIONS }
export type ApiOperations = typeof API_OPERATIONS
