import { sql } from "drizzle-orm"
import { intakePullRequests as pullRequests, intakeRepositories as repositories } from "../../../db/core/schema/intake"

// What the store and the counts of the intake have to agree on, about a pull request beside its repository.

// Whether it is read at all: its repository is enabled, or a person asked for it alone since that was disabled. Never while the
// repository is archived.
export const isTakenUp = sql`(${repositories.archivedAt} is null and (${repositories.enabled} or ${pullRequests.runsWhileDisabled}))`

// Whether it was merged in the period of the last backfill of its repository.
export const isInBackfill = sql`coalesce(${pullRequests.mergedAt} <= coalesce((${repositories.backfill}->>'until')::timestamptz, (${repositories.backfill}->>'startedAt')::timestamptz)
  and ${pullRequests.mergedAt} >= coalesce((${repositories.backfill}->>'since')::timestamptz, '-infinity'), false)`

export const hasUnfinishedBackfill = sql`(${repositories.backfill} is not null and ${repositories.backfill}->>'finishedAt' is null)`
