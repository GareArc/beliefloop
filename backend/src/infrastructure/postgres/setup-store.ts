import { eq, sql } from "drizzle-orm"
import type { SetupStore } from "../../application/setup"
import type { Database } from "./database"
import { translated } from "./errors"
import { memberOnboardings, workspaceSetups } from "../../../db/core/schema/workspace"

export function createSetupStore({ db }: Pick<Database, "db">): SetupStore {
  const completion: SetupStore["completion"] = async workspaceId => {
    const [row] = await translated(() => db.select().from(workspaceSetups).where(eq(workspaceSetups.workspaceId, workspaceId)))
    return row ? { at: row.completedAt, by: row.completedBy } : null
  }
  const acknowledgement: SetupStore["acknowledgement"] = async personId => {
    const [row] = await translated(() => db.select().from(memberOnboardings).where(eq(memberOnboardings.personId, personId)))
    return row?.acknowledgedAt ?? null
  }

  return {
    completion,
    acknowledgement,
    // The primary key lets one of several writers in. No row is ever deleted, so whoever comes later finds the first one.
    async complete(workspaceId, { at, by }) {
      await translated(() => db.insert(workspaceSetups).values({ workspaceId, completedAt: at, completedBy: by }).onConflictDoNothing())
      return (await completion(workspaceId))!
    },
    async acknowledge(personId, at) {
      await translated(() => db.insert(memberOnboardings).values({ personId, acknowledgedAt: at }).onConflictDoNothing())
      return (await acknowledgement(personId))!
    },
    async welcome(workspaceId, personId) {
      const setup = sql`(select ${workspaceSetups.completedAt} from ${workspaceSetups} where ${workspaceSetups.workspaceId} = ${workspaceId})`
      const onboarding = sql`(select ${memberOnboardings.acknowledgedAt} from ${memberOnboardings} where ${memberOnboardings.personId} = ${personId})`
      const [row] = await translated(() => db.execute<{ setup: string | Date | null; onboarding: string | Date | null }>(sql`select ${setup} as setup, ${onboarding} as onboarding`))
      return { setupCompletedAt: toTimestamp(row!.setup), onboardedAt: toTimestamp(row!.onboarding) }
    },
  }
}

const toTimestamp = (value: string | Date | null) => (value === null ? null : new Date(value).toISOString())
