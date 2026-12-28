import { and, desc, eq, gte, inArray, lt, or, type SQL, sql } from "drizzle-orm"
import type { Timestamp } from "@beliefloop/contracts"
import type { AnyAction, AuditEvent, AuditOutcome, AuditQuery, AuditReader, AuditRecord, AuditStore } from "../../modules/audit"
import type { Database } from "./database"
import { translated } from "./errors"
import { auditEvents } from "../../../db/core/schema/audit"
import { settingsChanges } from "../../../db/core/schema/settings"
import { workspaceSetups } from "../../../db/core/schema/workspace"
import type { Queries } from "./transaction"

const targetOf = (target: AuditRecord["target"]) => ({ targetKind: target?.kind ?? null, targetId: target?.id ?? null })

// Use it inside of the transaction of the change that it records.
export async function addAuditRecord(queries: Queries, { actor, target, ...record }: AuditRecord): Promise<number> {
  const row = { ...record, ...targetOf(target), actorKind: actor.kind, memberId: actor.kind === "member" ? actor.memberId : null }
  const [added] = await translated(() => queries.insert(auditEvents).values(row).returning({ id: auditEvents.id }))
  return added!.id
}

export function createAuditStore({ db }: Pick<Database, "db">): AuditStore {
  return {
    add: record => addAuditRecord(db, record),
    async end(id, { target, ...end }) {
      await translated(() => db.update(auditEvents).set({ ...end, ...targetOf(target) }).where(eq(auditEvents.id, id)))
    },
  }
}

const SETTINGS_PREFIX = "settings."
const toSettingsEvent = ({ id, area, at, actor, action, outcome, version, keys, correlationId }: typeof settingsChanges.$inferSelect): AuditEvent => ({
  id: `settings:${id}`,
  at,
  actor: { kind: actor.kind, memberId: actor.kind === "member" ? actor.memberId : null },
  action: `${SETTINGS_PREFIX}${action}`,
  target: { kind: "settings", id: area },
  outcome: outcome === "applied" ? "applied" : "refused",
  reason: outcome === "applied" ? null : outcome,
  details: { version, keys },
  correlationId,
  endedAt: at,
})
const toAuditEvent = ({ id, memberId, actorKind, targetKind, targetId, ...rest }: typeof auditEvents.$inferSelect): AuditEvent => ({
  ...rest,
  id: `audit:${id}`,
  actor: { kind: actorKind, memberId },
  target: targetKind !== null && targetId !== null ? { kind: targetKind, id: targetId } : null,
})
const toSetupEvent = ({ workspaceId, completedAt: at, completedBy: memberId }: typeof workspaceSetups.$inferSelect): AuditEvent => ({
  id: `setup:${workspaceId}`,
  at,
  actor: { kind: "member", memberId },
  action: "setup.completed",
  target: { kind: "workspace", id: workspaceId },
  outcome: "applied",
  reason: null,
  details: {},
  correlationId: null,
  endedAt: at,
})

// The records that make up the list. Within one moment they follow in this order.
const SOURCES = ["audit", "settings", "setup"] as const
type Source = (typeof SOURCES)[number]
type Position = { at: Timestamp; source: Source; id: string }
const rankOf = (source: Source) => SOURCES.indexOf(source)
// The number of a record. An ID that no record has finds none.
const numberOf = (id: string) => (/^\d{1,15}$/.test(id) ? Number(id) : 0)

function positionOf({ id, at }: Pick<AuditEvent, "id" | "at">): Position {
  const [source, ...rest] = id.split(":")
  return { at, source: source as Source, id: rest.join(":") }
}
function byPosition(one: Position, other: Position): number {
  if (one.at !== other.at) return one.at < other.at ? 1 : -1
  return rankOf(one.source) - rankOf(other.source) || numberOf(other.id) - numberOf(one.id)
}

// Each record is read with the filters and the limit of the page, so a long history costs no more than a short one.
export function createAuditReader({ db }: Pick<Database, "db">): AuditReader {
  type Table = typeof auditEvents | typeof settingsChanges

  function within(table: Table, source: Source, { from, to }: AuditQuery, after: Position | null): (SQL | undefined)[] {
    const atThatMoment = after && (rankOf(source) > rankOf(after.source) ? undefined : source === after.source ? lt(table.id, numberOf(after.id)) : sql`false`)
    return [from === undefined ? undefined : gte(table.at, from), to === undefined ? undefined : lt(table.at, to), after ? or(lt(table.at, after.at), and(eq(table.at, after.at), atThatMoment ?? sql`true`)) : undefined]
  }

  async function auditPage(query: AuditQuery, after: Position | null): Promise<AuditEvent[]> {
    const { memberId, actorKind, action, outcome, targetKind, targetId, limit } = query
    // A name that only another record knows matches nothing here.
    const equals = [
      [auditEvents.memberId, memberId],
      [auditEvents.actorKind, actorKind],
      [auditEvents.action, action],
      [auditEvents.outcome, outcome],
      [auditEvents.targetKind, targetKind],
      [auditEvents.targetId, targetId],
    ] as const
    const matches = and(...equals.map(([column, value]) => (value === undefined ? undefined : eq(column, value))), ...within(auditEvents, "audit", query, after))
    const rows = await translated(() => db.select().from(auditEvents).where(matches).orderBy(desc(auditEvents.at), desc(auditEvents.id)).limit(limit))
    return rows.map(toAuditEvent)
  }

  async function settingsPage(query: AuditQuery, after: Position | null): Promise<AuditEvent[]> {
    const { memberId, actorKind, action, outcome, targetKind, targetId, limit } = query
    const OUTCOMES: Partial<Record<AuditOutcome, ("applied" | "conflict" | "refused")[]>> = { applied: ["applied"], refused: ["conflict", "refused"] }
    const isElsewhere = (action !== undefined && !action.startsWith(SETTINGS_PREFIX)) || (outcome !== undefined && !OUTCOMES[outcome]) || (targetKind !== undefined && targetKind !== "settings")
    if (isElsewhere) return []
    const matches = and(
      memberId === undefined ? undefined : eq(sql`${settingsChanges.actor} ->> 'memberId'`, memberId),
      actorKind === undefined ? undefined : eq(sql`${settingsChanges.actor} ->> 'kind'`, actorKind),
      action === undefined ? undefined : eq(settingsChanges.action, action.slice(SETTINGS_PREFIX.length) as (typeof settingsChanges.$inferSelect)["action"]),
      outcome === undefined ? undefined : inArray(settingsChanges.outcome, OUTCOMES[outcome]!),
      targetId === undefined ? undefined : eq(settingsChanges.area, targetId),
      ...within(settingsChanges, "settings", query, after),
    )
    const rows = await translated(() => db.select().from(settingsChanges).where(matches).orderBy(desc(settingsChanges.at), desc(settingsChanges.id)).limit(limit))
    return rows.map(toSettingsEvent)
  }

  // There is at most one per workspace, so it is read and then compared.
  async function setups({ memberId, actorKind, action, outcome, targetKind, targetId, from, to }: AuditQuery, after: Position | null): Promise<AuditEvent[]> {
    const same = <T>(asked: T | undefined, found: T) => asked === undefined || asked === found
    const events = (await translated(() => db.select().from(workspaceSetups).limit(1))).map(toSetupEvent)
    return events.filter(
      event =>
        same(memberId, event.actor.memberId) &&
        same(actorKind, event.actor.kind) &&
        same<AnyAction>(action, event.action) &&
        same(outcome, event.outcome) &&
        same(targetKind, event.target!.kind) &&
        same(targetId, event.target!.id) &&
        (from === undefined || event.at >= from) &&
        (to === undefined || event.at < to) &&
        (after === null || byPosition(after, positionOf(event)) < 0),
    )
  }

  async function find(id: string): Promise<Position | null> {
    const { source, id: key } = positionOf({ id, at: "" })
    const table = source === "audit" ? auditEvents : source === "settings" ? settingsChanges : null
    if (table) {
      const [row] = await translated(() => db.select({ at: table.at }).from(table).where(eq(table.id, numberOf(key))))
      return row ? { at: row.at, source, id: key } : null
    }
    const [row] = source === "setup" ? await translated(() => db.select({ at: workspaceSetups.completedAt }).from(workspaceSetups).where(eq(workspaceSetups.workspaceId, key))) : []
    return row ? { at: row.at, source, id: key } : null
  }

  return {
    async list(query) {
      const after = query.after === undefined ? null : await find(query.after)
      if (query.after !== undefined && !after) return null
      const pages = await Promise.all([auditPage(query, after), settingsPage(query, after), setups(query, after)])
      return pages
        .flat()
        .map(event => ({ event, position: positionOf(event) }))
        .toSorted((one, other) => byPosition(one.position, other.position))
        .slice(0, query.limit)
        .map(({ event }) => event)
    },
  }
}
