import { z } from "zod"
import { Timestamp, type ValueOf } from "../primitives"
import { HttpMethod, operation } from "./operation"

// What the system is doing, from what it recorded. Owner: the status service.

// - unconfigured: something that an operator has to provide is missing.
// - disabled: somebody switched it off on purpose.
// - waiting: there is work, and it has not started or waits for a time or for something else.
// - running: an attempt works on it now.
// - idle: nothing is left to do. It says nothing about whether anything was found.
// - failed: the last attempt failed. An action or a retry is due.
// - unknown: nothing was recorded that would tell.
export const OperationalState = {
  Unconfigured: "unconfigured",
  Disabled: "disabled",
  Waiting: "waiting",
  Running: "running",
  Idle: "idle",
  Failed: "failed",
  Unknown: "unknown",
} as const
export type OperationalState = ValueOf<typeof OperationalState>

export const SystemStatus = z.strictObject({
  pollSeconds: z.int().positive(),
  serverTime: Timestamp,
})
export type SystemStatus = z.infer<typeof SystemStatus>

export const STATUS_OPERATIONS = {
  getStatus: operation({ method: HttpMethod.Get, path: "/api/status", summary: "What the system is doing. Reads records only and calls no model and no other service", response: SystemStatus }),
}
