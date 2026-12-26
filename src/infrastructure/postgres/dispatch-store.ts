import { and, asc, count, desc, eq, gte, inArray, isNull, lte, notInArray, ne, sql } from "drizzle-orm"
import { type BeliefRef, OperationError, OperationErrorCode, TraceEventName, type Watermark } from "../../../contracts"
import type { TraceStore } from "../../modules/trace"
import { explorationTasks, partition, periodOf, SeedOrigin, seedsLeft, selectBatch, type SeedAllowance, type WaitingSeed } from "../../runtime/batches"
import { historyOf } from "../../runtime/budget"
import { CandidateState, independentOf, reviewTaskId } from "../../runtime/candidates"
import { DispatchState, type DispatchStore, type DispatchTask, TakeStatus, type TaskOwner } from "../../runtime/dispatch-store"
import type { Database } from "./database"
import { DatabaseError, translated } from "./errors"
import { isCandidate } from "./candidate-store"
import { dispatchCursor, dispatches } from "./schema/dispatch"
import { candidates, seeds } from "./schema/scheduling"
import { createPostgresTraceStore } from "./trace-store"
import type { Queries } from "./transaction"

const isPending = eq(dispatches.state, DispatchState.Pending)
// The first key of the advisory lock that every attempt at a task takes to spend a model call or to decide.
const TASK_LOCKS = 7_203_115
const isWaiting = isNull(seeds.startedAt)
const REVIEWS_AT_ONCE = 100
// One statement takes at most 65,535 values, and a page of commits can hold more Seeds than that allows.
const ROWS_PER_INSERT = 1_000

// Everyone who changes the schedule holds the cursor row until the end of the transaction, so two processes never see
// the same allowance or the same waiting Seeds.
async function lockSchedule(queries: Queries): Promise<Watermark> {
  const [row] = await queries.select().from(dispatchCursor).for("update")
  if (!row) throw new DatabaseError(OperationErrorCode.Misconfigured, "The dispatch cursor is missing")
  return row.watermark
}

// How many Seeds started in the period of `now`, and how many of them were no new evidence.
export async function startedIn(queries: Queries, now: Date, { periodMs }: SeedAllowance) {
  const [row] = await queries
    .select({
      all: count(),
      internal: sql<number>`count(*) filter (where ${seeds.origin} <> ${SeedOrigin.Evidence})`.mapWith(Number),
    })
    .from(seeds)
    .where(gte(seeds.startedAt, periodOf(now, periodMs).toISOString()))
  return row!
}

async function storeTasks(queries: Queries, tasks: DispatchTask[], now: Date): Promise<void> {
  if (tasks.length === 0) return
  const rows = tasks.map(({ taskId, role, unit, causes, review }) => ({
    taskId,
    role,
    review,
    seeds: unit.seeds,
    minWatermark: unit.minWatermark,
    causes,
    state: DispatchState.Pending,
    attempts: 0,
    claimableAt: now.toISOString(),
  }))
  await queries.insert(dispatches).values(rows)
}

const toTask = ({ taskId, role, review, seeds, minWatermark, causes }: typeof dispatches.$inferSelect): DispatchTask => ({
  taskId,
  role,
  unit: { seeds, minWatermark },
  causes,
  review,
})
const refersTo = ({ belief_id, revision }: BeliefRef) => JSON.stringify([{ belief_id, revision }])

export function createDispatchStore(database: Pick<Database, "db" | "transaction">): DispatchStore {
  const { db, transaction } = database
  const traces = createPostgresTraceStore(database)

  // Attempts at one task take turns here, so of two that see the last call left only the first spends it. The advisory
  // lock also covers a task without a row. The row lock lets nobody else claim the task before the work is stored.
  const whileOwning = <T>(owner: TaskOwner, work: (inside: TraceStore) => Promise<T>) =>
    transaction(async queries => {
      await queries.execute(sql`select pg_advisory_xact_lock(${TASK_LOCKS}, hashtext(${owner.taskId}))`)
      const [row] = await queries
        .select({ claim: dispatches.claim })
        .from(dispatches)
        .where(eq(dispatches.taskId, owner.taskId))
        .for("update")
      const owns = row ? owner.claim !== null && row.claim === owner.claim : owner.claim === null
      if (!owns) throw new OperationError(OperationErrorCode.Cancelled, "Another attempt has taken over this task")
      return work(createPostgresTraceStore({ db: queries }))
    })

  return {
    async cursor() {
      const [row] = await translated(() => db.select().from(dispatchCursor))
      if (!row) throw new DatabaseError(OperationErrorCode.Misconfigured, "The dispatch cursor is missing")
      return row.watermark
    },

    // The conditional update also locks the cursor, so of several processes with one page only the first stores it.
    advance: ({ from, to, seeds: created, roles, outdated }) =>
      transaction(async queries => {
        const moved = await queries
          .update(dispatchCursor)
          .set({ watermark: to })
          .where(eq(dispatchCursor.watermark, from))
          .returning()
        if (moved.length === 0) return false
        for (const ref of outdated) {
          await queries
            .delete(seeds)
            .where(and(isWaiting, eq(seeds.beliefId, ref.belief_id), eq(seeds.revision, ref.revision)))
          await queries
            .update(candidates)
            .set({ state: CandidateState.Outdated, reason: `It rests on ${ref.belief_id}@${ref.revision}, which is no longer Active` })
            .where(and(eq(candidates.state, CandidateState.Waiting), sql`${candidates.dependencies} @> ${refersTo(ref)}::text::jsonb`))
        }
        const rows = created.flatMap(({ ref, ...seed }) =>
          roles.map(role => ({ ...seed, role, beliefId: ref.belief_id, revision: ref.revision })),
        )
        for (let first = 0; first < rows.length; first += ROWS_PER_INSERT) {
          await queries.insert(seeds).values(rows.slice(first, first + ROWS_PER_INSERT))
        }
        return true
      }),

    start: ({ now, roles, batch: policy, allowance, flushNow }) =>
      transaction(async queries => {
        const watermark = await lockSchedule(queries)
        // One more than a batch holds of each kind is enough to choose from.
        const waitingOf = (evidence: boolean) =>
          queries
            .select()
            .from(seeds)
            .where(and(isWaiting, inArray(seeds.role, roles), (evidence ? eq : ne)(seeds.origin, SeedOrigin.Evidence)))
            .orderBy(asc(seeds.watermark), asc(seeds.position), asc(seeds.id))
            .limit(policy.seeds + 1)
        const rows = [...(await waitingOf(true)), ...(await waitingOf(false))]
        const waiting = rows.map(({ id, beliefId, revision, cause, watermark, position, recordedAt, ...seed }) => ({
          ...seed,
          id,
          ref: { belief_id: beliefId, revision },
          cause: cause!,
          watermark: watermark!,
          position: position!,
          recordedAt: recordedAt!,
        })) satisfies WaitingSeed[]
        const started = await startedIn(queries, now, allowance)
        const { batch, held } = selectBatch({ waiting, started, allowance, policy, now, flushNow })
        const tasks = partition(batch, watermark, policy.unitSize)
        for (const { taskId, role, unit } of tasks) {
          const ids = unit.seeds.map(
            ref => waiting.find(seed => seed.role === role && seed.ref.belief_id === ref.belief_id && seed.ref.revision === ref.revision)!.id,
          )
          await queries.update(seeds).set({ startedAt: now.toISOString(), taskId }).where(inArray(seeds.id, ids))
        }
        await storeTasks(queries, tasks, now)
        return { tasks: tasks.length, seeds: batch.length, held }
      }),

    explore: (beliefs, { now, roles, batch, allowance, exploration }) =>
      transaction(async queries => {
        const nothing = { tasks: 0, seeds: 0, held: false }
        const watermark = await lockSchedule(queries)
        const [waiting] = await queries.select({ id: seeds.id }).from(seeds).where(and(isWaiting, inArray(seeds.role, roles))).limit(1)
        const [last] = await queries
          .select({ startedAt: seeds.startedAt })
          .from(seeds)
          .where(eq(seeds.origin, SeedOrigin.Exploration))
          .orderBy(desc(seeds.startedAt))
          .limit(1)
        if (waiting || (last && now.getTime() - Date.parse(last.startedAt!) < exploration.everyMs)) return nothing

        const left = seedsLeft(allowance, await startedIn(queries, now, allowance))
        const latest = await queries
          .select({ beliefId: seeds.beliefId, at: sql<string>`max(${seeds.startedAt})`.mapWith(seeds.startedAt) })
          .from(seeds)
          .groupBy(seeds.beliefId)
        const lastStart = new Map(latest.map(({ beliefId, at }) => [beliefId, at]))
        const startOf = ({ belief_id }: BeliefRef) => lastStart.get(belief_id) ?? ""
        const chosen = beliefs
          .toSorted((a, b) => (startOf(a) < startOf(b) ? -1 : startOf(a) > startOf(b) ? 1 : 0))
          .slice(0, Math.min(exploration.seeds, Math.floor(left.internal / roles.length)))
        const tasks = explorationTasks(chosen, roles, watermark, batch.unitSize, now)
        const rows = tasks.flatMap(({ taskId, role, unit }) =>
          unit.seeds.map(({ belief_id, revision }) => ({
            beliefId: belief_id,
            revision,
            role,
            origin: SeedOrigin.Exploration,
            startedAt: now.toISOString(),
            taskId,
          })),
        )
        if (rows.length > 0) await queries.insert(seeds).values(rows)
        await storeTasks(queries, tasks, now)
        return { tasks: tasks.length, seeds: rows.length, held: false }
      }),

    async lastExploration() {
      const at = sql<string | null>`coalesce(max(${seeds.startedAt}) filter (where ${seeds.origin} = ${SeedOrigin.Exploration}), min(${seeds.startedAt}))`
      const [row] = await translated(() => db.select({ at }).from(seeds))
      return row?.at ? new Date(row.at) : null
    },

    startReviews: now =>
      transaction(async queries => {
        const watermark = await lockSchedule(queries)
        const reviewing = await queries
          .select({ dependencies: candidates.dependencies })
          .from(candidates)
          .where(eq(candidates.state, CandidateState.Reviewing))
        const due = await queries
          .select()
          .from(candidates)
          .where(and(eq(candidates.state, CandidateState.Waiting), lte(candidates.quietUntil, now.toISOString())))
          .orderBy(asc(candidates.quietUntil), asc(candidates.operationId), asc(candidates.resultIndex), asc(candidates.outputIndex))
          .limit(REVIEWS_AT_ONCE)
          .for("update")
        const free = independentOf(due, reviewing.flatMap(({ dependencies }) => dependencies))
        const tasks = free.map(({ operationId, resultIndex, outputIndex, round }): DispatchTask => {
          const review = { candidate: { operationId, output: { resultIndex, outputIndex } }, round: round + 1 }
          const unit = { seeds: [], minWatermark: watermark }
          return { taskId: reviewTaskId(review), role: "skeptic", unit, causes: [operationId], review }
        })
        for (const { review } of tasks) {
          await queries.update(candidates).set({ state: CandidateState.Reviewing, round: review!.round }).where(isCandidate(review!.candidate))
        }
        await storeTasks(queries, tasks, now)
        return tasks.length
      }),

    async countWaiting() {
      const [seed] = await translated(() => db.select({ waiting: count() }).from(seeds).where(isWaiting))
      const [candidate] = await translated(() =>
        db.select({ waiting: count() }).from(candidates).where(eq(candidates.state, CandidateState.Waiting)),
      )
      return { seeds: seed!.waiting, candidates: candidate!.waiting }
    },

    claim: ({ now, leaseEnd, except = [] }) =>
      transaction(async queries => {
        const [next] = await queries
          .select({ taskId: dispatches.taskId })
          .from(dispatches)
          .where(and(isPending, notInArray(dispatches.role, except), lte(dispatches.claimableAt, now.toISOString())))
          .orderBy(asc(dispatches.claimableAt), asc(dispatches.taskId))
          .limit(1)
          .for("update", { skipLocked: true })
        if (!next) return null
        const claim = crypto.randomUUID()
        const [row] = await queries
          .update(dispatches)
          .set({ claim, attempts: sql`${dispatches.attempts} + 1`, claimableAt: leaseEnd.toISOString() })
          .where(eq(dispatches.taskId, next.taskId))
          .returning()
        const { attempts, failure } = row!
        return { ...toTask(row!), attempts, failure, claim }
      }),

    settle({ taskId, claim }, settlement) {
      const owned = and(eq(dispatches.taskId, taskId), eq(dispatches.claim, claim), isPending)
      const { state } = settlement
      const failure = "failure" in settlement ? settlement.failure : null
      const retry = state === DispatchState.Pending && {
        claimableAt: settlement.claimableAt.toISOString(),
        ...(!settlement.countsAttempt && { attempts: sql`${dispatches.attempts} - 1` }),
      }
      return transaction(async queries => {
        const [settled] = await queries
          .update(dispatches)
          .set({ state, failure, claim: null, ...retry })
          .where(owned)
          .returning({ review: dispatches.review })
        if (settled?.review && settlement.state === DispatchState.Failed) {
          const { candidate, round } = settled.review
          await queries
            .update(candidates)
            .set({ state: CandidateState.Unresolved, reason: `Its review failed: ${settlement.failure.message}` })
            .where(and(isCandidate(candidate), eq(candidates.state, CandidateState.Reviewing), eq(candidates.round, round)))
        }
        return settled !== undefined
      })
    },

    async countPending(except = []) {
      const [row] = await translated(() => db.select({ pending: count() }).from(dispatches).where(and(isPending, notInArray(dispatches.role, except))))
      return row!.pending
    },

    take: (taskId, { now, leaseEnd }) =>
      transaction(async queries => {
        const [row] = await queries.select().from(dispatches).where(eq(dispatches.taskId, taskId)).for("update")
        if (!row) return { status: TakeStatus.Unmanaged }
        if (row.claim && Date.parse(row.claimableAt) > now.getTime()) return { status: TakeStatus.Busy }
        const claim = crypto.randomUUID()
        await queries
          .update(dispatches)
          .set({ claim, claimableAt: leaseEnd.toISOString() })
          .where(eq(dispatches.taskId, taskId))
        const { attempts, failure } = row
        const task = { ...toTask(row), attempts, failure, claim }
        return { status: TakeStatus.Taken, task, claimableAt: new Date(row.claimableAt) }
      }),

    async giveBack({ taskId, claim }, { completed, claimableAt }) {
      const finished = completed && { state: DispatchState.Completed, failure: null }
      const given = await translated(() =>
        db
          .update(dispatches)
          .set({ claim: null, claimableAt: claimableAt.toISOString(), ...finished })
          .where(and(eq(dispatches.taskId, taskId), eq(dispatches.claim, claim)))
          .returning({ taskId: dispatches.taskId }),
      )
      return given.length > 0
    },

    tracesOf(owner, admission) {
      return {
        ...traces,
        append(run, event) {
          // A retry goes by the recorded disposition of its task, so there is one at most.
          if (event.name === TraceEventName.DispositionRecorded) {
            return whileOwning(owner, async inside => {
              const isDecided = (await historyOf(inside, owner.taskId)).some(({ name }) => name === event.name)
              if (isDecided) throw new OperationError(OperationErrorCode.AlreadyDecided, "This review already has a disposition")
              return inside.append(run, event)
            })
          }
          if (!admission.isNeededFor(event)) return traces.append(run, event)
          return whileOwning(owner, async inside => {
            admission.check(await historyOf(inside, owner.taskId))
            return inside.append(run, event)
          })
        },
        // A failed insert would end the transaction, so an existing decision is looked up first. The lock keeps it valid.
        appendJudgment: (run, event) =>
          whileOwning(owner, async inside => ((await inside.findJudgment(run.taskId)) ? null : inside.appendJudgment(run, event))),
      }
    },
  }
}
