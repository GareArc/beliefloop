import { createAnalyticsHandlers } from "../application/analytics"
import { createModelHandlers } from "../application/models"
import type { People } from "../application/people"
import { createEndpointChecker, runsLocally } from "../infrastructure/models"
import { createAnalyticsRecords } from "../infrastructure/postgres/analytics-records"
import { createModelCallRecords } from "../infrastructure/postgres/model-call-records"
import type { Topics } from "../modules/topics"
import type { Foundation } from "./platform"

export type MeasurementParts = Pick<Foundation, "clock" | "database" | "modelProviders" | "modelSettings"> & { topics: Topics; people: People }

// The models of the roles with their keys, their prices and what they used (#96, #119), and the numbers over time (#115).
// Both count the calls of the models with the same query.
export function createMeasurement({ clock, database, modelProviders, modelSettings, topics, people }: MeasurementParts) {
  const [isCharged, now] = [(model: string) => !runsLocally(model), () => clock.now()]
  const models = createModelHandlers({
    models: modelSettings,
    checker: createEndpointChecker(modelProviders),
    records: createModelCallRecords(database),
    isCharged,
    now,
  })
  return { ...models, ...createAnalyticsHandlers({ records: createAnalyticsRecords(database), topics, people, isCharged, now }) }
}
