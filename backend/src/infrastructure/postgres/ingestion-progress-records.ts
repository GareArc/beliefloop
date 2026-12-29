import { countDistinct, eq, isNull, type SQL, sql } from "drizzle-orm"
import type { IngestionRecords } from "../../application/ingestion-progress"
import { DeliveryState } from "../../modules/sources"
import type { Database } from "./database"
import { translated } from "./errors"
import { isInBackfill, isTakenUp } from "./intake-conditions"
import { beliefs, commits } from "../../../db/core/schema/cognition"
import { intakeDeliveries as deliveries, intakeDocumentVersions as versions, intakePullRequests as pullRequests, intakeRepositories as repositories } from "../../../db/core/schema/intake"

const tally = (where: SQL) => sql<number>`count(distinct ${deliveries.id}) filter (where ${where})`.mapWith(Number)

// One read of the deliveries with what they created. It is the same split into held, running and waiting as in the counts of
// the status, and a test compares the two.
export function createIngestionProgressRecords({ db }: Pick<Database, "db">): IngestionRecords {
  return {
    async progress(now) {
      const at = sql`${now.toISOString()}::timestamptz`
      const is = (state: DeliveryState) => sql`${deliveries.state} = ${state}`
      const isPullRequest = sql`${pullRequests.deliveryId} is not null`
      const isProcessing = sql`(${is(DeliveryState.Pending)} and ${deliveries.claim} is not null and ${deliveries.claimableAt} > ${at})`
      const isHeld = sql`(${isPullRequest} and (not ${isTakenUp} or coalesce(${repositories.pausedUntil} > ${at}, false)))`
      const isWaiting = sql`(${is(DeliveryState.Pending)} and not ${isProcessing} and not ${isHeld})`
      const isNewest = sql`not exists (select 1 from intake_document_versions as later where later.document = ${versions.document} and later.version > ${versions.version})`
      const inBackfill = sql<boolean>`(${isPullRequest} and ${isInBackfill})`
      const rows = await translated(() =>
        db
          .select({
            repository: pullRequests.repository,
            inBackfill,
            accepted: tally(sql`true`),
            waiting: tally(isWaiting),
            held: tally(sql`${is(DeliveryState.Pending)} and not ${isProcessing} and ${isHeld}`),
            processing: tally(isProcessing),
            admitted: tally(is(DeliveryState.Admitted)),
            empty: tally(is(DeliveryState.Empty)),
            failed: tally(is(DeliveryState.Failed)),
            retrying: tally(sql`${isWaiting} and ${deliveries.failure} is not null`),
            retryable: tally(sql`${is(DeliveryState.Failed)} and case when ${isPullRequest} then ${isTakenUp} else ${isNewest} end`),
            beliefs: countDistinct(beliefs.id),
          })
          .from(deliveries)
          .leftJoin(pullRequests, eq(pullRequests.deliveryId, deliveries.id))
          .leftJoin(repositories, eq(repositories.repository, pullRequests.repository))
          .leftJoin(versions, eq(versions.deliveryId, deliveries.id))
          .leftJoin(commits, eq(commits.operationId, deliveries.operationId))
          .leftJoin(beliefs, eq(beliefs.createdWatermark, commits.watermark))
          .where(isNull(repositories.archivedAt))
          .groupBy(pullRequests.repository, inBackfill),
      )
      return rows.map(({ repository, inBackfill, ...facts }) => ({ repository, inBackfill, facts }))
    },
  }
}
