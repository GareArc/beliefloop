import { EVIDENCE_OPERATIONS } from "./evidence"
import { INTAKE_OPERATIONS } from "./intake"
import { TOPIC_OPERATIONS } from "./topics"
import { WORKSPACE_OPERATIONS } from "./workspace"

export * from "./operation"
export * from "./workspace"
export * from "./evidence"
export * from "./topics"
export * from "./intake"

export const API_OPERATIONS = { ...WORKSPACE_OPERATIONS, ...EVIDENCE_OPERATIONS, ...TOPIC_OPERATIONS, ...INTAKE_OPERATIONS }
export type ApiOperations = typeof API_OPERATIONS
