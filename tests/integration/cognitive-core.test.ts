import { afterAll, beforeAll } from "bun:test"
import { describeCognitiveCore } from "../conformance/cognitive-core"
import { createStoredCore, emptyBeliefSpace } from "./canonical"
import { createMigratedDatabase } from "./support"

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>

beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())

describeCognitiveCore("PostgreSQL", async () => {
  await emptyBeliefSpace(migrated.database)
  return createStoredCore(migrated.database)
})
