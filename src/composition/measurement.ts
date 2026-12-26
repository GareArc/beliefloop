import { createModelHandlers } from "../application/models"
import { createEndpointChecker, runsLocally } from "../infrastructure/models"
import { createModelCallRecords } from "../infrastructure/postgres/model-call-records"
import type { Foundation } from "./platform"

// The models of the roles, their keys and what they used (#96).
export function createMeasurement({ clock, database, modelSettings }: Pick<Foundation, "clock" | "database" | "modelSettings">) {
  return createModelHandlers({
    models: modelSettings,
    checker: createEndpointChecker(),
    records: createModelCallRecords(database),
    isCharged: model => !runsLocally(model),
    now: () => clock.now(),
  })
}
