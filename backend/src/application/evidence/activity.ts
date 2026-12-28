import {
  ActorKind,
  type ActorRef,
  type CommitFeedEntry,
  type Id,
  MutationType,
  type TicketRecord,
  type Timestamp,
} from "@beliefloop/contracts"
import { type ActivityEvent, ActivityType, type EVIDENCE_OPERATIONS, type Handlers } from "@beliefloop/contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import { MaintenanceResult, MaintenanceTrigger, maintenanceIn, type RecordedMaintenanceRun } from "../../modules/dream"
import { FindingOrder, type FindingQuery, type Interaction } from "../../modules/interaction"
import { admittedBy, runRecord, type TraceCatalog } from "../../modules/trace"
import { alignedIn, inferencesIn, type JudgmentViews, type PublicJudgment, unresolvedIn } from "./judgments"
import { processingStateOf } from "../findings"

// The recorded events of one type. An event is stable: asking again gives the same ID and time. A source that cannot
// answer rejects, so that the activity says so and never leaves its events out silently.
export type ActivitySource = {
  type: ActivityType
  count(): Promise<number>
  // The last ones first. Events of the same moment are in descending order of their ID.
  latest(limit: number): Promise<ActivityEvent[]>
}

const lastFirst = (a: ActivityEvent, b: ActivityEvent) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1)
const NOTHING = { judgmentId: null, ticketIds: [], beliefs: [], intake: null }

export function createActivityHandler(sources: ActivitySource[]): Handlers<typeof EVIDENCE_OPERATIONS>["listActivity"] {
  return async ({ query: { type, limit, offset } }) => {
    const counted = await Promise.all(sources.map(async source => [source.type, await source.count()] as const))
    const asked = sources.filter(source => type === undefined || source.type === type)
    // Whatever stands on this page is among the last ones of its own source.
    const events = (await Promise.all(asked.map(source => source.latest(offset + limit)))).flat().sort(lastFirst)
    const none = Object.fromEntries(Object.values(ActivityType).map(each => [each, 0])) as Record<ActivityType, number>
    const counts = { ...none, ...Object.fromEntries(counted) }
    const total = asked.reduce((sum, source) => sum + counts[source.type], 0)
    return { items: events.slice(offset, offset + limit), total, limit, offset, counts }
  }
}

function outcomeOf(judgment: PublicJudgment): string {
  if (judgment.tickets.length > 0) return "finding"
  if (alignedIn(judgment) > 0) return "aligned"
  if (inferencesIn(judgment) > 0) return "inferred"
  return unresolvedIn(judgment) === judgment.record.results.length ? "unresolved" : "none"
}

export function investigationActivity(judgments: Pick<JudgmentViews, "count" | "latest" | "createdBy" | "summaries">): ActivitySource {
  return {
    type: ActivityType.Investigation,
    count: () => judgments.count(),
    async latest(limit) {
      const latest = await judgments.latest(limit)
      const [summaries, created] = await Promise.all([judgments.summaries(latest), judgments.createdBy(latest)])
      return latest.map((judgment, index) => {
        const { operationId, actor, recordedAt, headline, ticketIds, displayId } = summaries[index]!
        return {
          ...NOTHING,
          id: `investigation:${operationId}`,
          type: ActivityType.Investigation,
          at: recordedAt,
          actor,
          headline: headline ?? displayId,
          outcome: outcomeOf(judgment),
          judgmentId: operationId,
          ticketIds,
          beliefs: created.get(operationId) ?? [],
        }
      })
    },
  }
}

const FINDINGS_PER_READ = 200

async function readFindings(interaction: Pick<Interaction, "list">, query: Partial<FindingQuery>, limit: number): Promise<TicketRecord[]> {
  const found: TicketRecord[] = []
  while (found.length < limit) {
    const { findings } = await interaction.list({ ...query, offset: found.length, limit: Math.min(FINDINGS_PER_READ, limit - found.length) })
    if (findings.length === 0) break
    found.push(...findings)
  }
  return found
}

export function publicationActivity(interaction: Pick<Interaction, "list" | "count">): ActivitySource {
  return {
    type: ActivityType.Publication,
    count: async () => (await interaction.count()).total,
    latest: async limit =>
      (await readFindings(interaction, {}, limit)).map(({ ticket }) => ({
        ...NOTHING,
        id: `publication:${ticket.id}`,
        type: ActivityType.Publication,
        at: ticket.publishedAt,
        actor: ticket.proposer,
        headline: ticket.question,
        outcome: "published",
        judgmentId: ticket.candidate.operationId,
        ticketIds: [ticket.id],
      })),
  }
}

export function feedbackActivity(interaction: Pick<Interaction, "list" | "count">): ActivitySource {
  return {
    type: ActivityType.Feedback,
    count: async () => (await interaction.count()).resolved,
    latest: async limit =>
      (await readFindings(interaction, { resolved: true, order: FindingOrder.LastResolved }, limit)).map(record => ({
        ...NOTHING,
        id: `feedback:${record.ticket.id}`,
        type: ActivityType.Feedback,
        at: record.resolution!.resolvedAt,
        actor: record.resolution!.resolver,
        headline: record.resolution!.conclusion,
        outcome: processingStateOf(record.intake!),
        ticketIds: [record.ticket.id],
        beliefs: admittedBy(record),
      })),
  }
}

type DreamRun = { taskId: Id; actor: ActorRef; at: Timestamp; run: RecordedMaintenanceRun }
type DreamPorts = { traces: Pick<TraceCatalog, "runsBy" | "eventsOf">; catalog: Pick<BeliefCatalog, "commitsBy" | "named"> }

const RUNS_PER_READ = 50

// What Dream wrote, and each check of guidance that left things as they are. A run that looked at anything else and
// changed nothing is no event.
export function maintenanceActivity({ traces, catalog }: DreamPorts): ActivitySource {
  // A run that ended never changes, so its events are read once in the life of this process.
  const ended = new Map<Id, DreamRun | null>()

  async function dreamRuns(): Promise<DreamRun[]> {
    const all = await traces.runsBy(ActorKind.Dream)
    const unread = all.filter(({ runId }) => !ended.has(runId))
    const open: DreamRun[] = []
    for (let start = 0; start < unread.length; start += RUNS_PER_READ) {
      const part = unread.slice(start, start + RUNS_PER_READ)
      const byRun = Map.groupBy(await traces.eventsOf(part.map(({ runId }) => runId)), ({ runId }) => runId)
      for (const { runId, taskId } of part) {
        const events = byRun.get(runId) ?? []
        const [record, run] = [runRecord(events), maintenanceIn(events)]
        const read = record && run ? { taskId, actor: record.actor, at: events.at(-1)!.timestamp, run } : null
        if (record?.end) ended.set(runId, read)
        else if (read) open.push(read)
      }
    }
    return [...open, ...all.flatMap(({ runId }) => ended.get(runId) ?? [])]
  }

  async function read(limit: number) {
    // One per task, whichever attempt came to an outcome.
    const settled = new Map((await dreamRuns()).filter(({ run }) => run.outcome).map(run => [run.taskId, run]))
    const checks = [...settled.values()].filter(
      ({ run }) => run.trigger === MaintenanceTrigger.Guidance && run.outcome!.result === MaintenanceResult.Unchanged,
    )
    return { settled, checks, written: await catalog.commitsBy(ActorKind.Dream, limit) }
  }

  return {
    type: ActivityType.Maintenance,
    async count() {
      const { checks, written } = await read(0)
      return written.total + checks.length
    },
    async latest(limit) {
      const { settled, checks, written } = await read(limit)
      const claims = new Map((await catalog.named(checks.map(({ run }) => run.target.belief_id))).map(({ id, claim }) => [id, claim]))
      const events = [
        ...written.entries.map(entry => toWritten(entry, settled.get(entry.commit.operation_id)?.run ?? null)),
        ...checks.map(({ taskId, actor, at, run }) => ({
          ...NOTHING,
          id: `maintenance:${taskId}`,
          type: ActivityType.Maintenance,
          at,
          actor,
          headline: claims.get(run.target.belief_id) ?? run.outcome!.reason,
          outcome: "checked",
          beliefs: [run.target],
          intake: run.guidance,
        })),
      ]
      return events.sort(lastFirst).slice(0, limit)
    },
  }
}

// The Beliefs stand here as the commit left them, so the time is that of this operation and never of a later retirement.
function toWritten({ commit, beliefs }: CommitFeedEntry, run: RecordedMaintenanceRun | null): ActivityEvent {
  const having = (type: MutationType) => beliefs.filter((_, index) => commit.changes[index]!.type === type)
  const [created, retired] = [having(MutationType.Create), having(MutationType.Retire)]
  const named = (created[0] ?? retired[0])!
  return {
    ...NOTHING,
    id: `maintenance:${commit.operation_id}`,
    type: ActivityType.Maintenance,
    at: named.retirement?.at ?? named.created_at,
    actor: commit.actor,
    headline: named.claim,
    outcome: retired.length === 0 ? "inferred" : created.length === 0 ? "retired" : "consolidated",
    beliefs: commit.changes.map(({ belief }) => belief),
    intake: run?.guidance ?? null,
  }
}
