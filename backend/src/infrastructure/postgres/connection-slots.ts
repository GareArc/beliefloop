import type { SQL } from "bun"
import { OperationErrorCode } from "@beliefloop/contracts"
import { DatabaseError } from "./errors"

export const CLOSE_TIMEOUT_SECONDS = 5

// Never sends more queries at once than the pool has connections. Bun 1.3.11 would otherwise put several prepared
// statements on one connection, where a query can hang forever or return rows without their last columns. Its only
// switch against that is an environment variable, which every way of starting the process would have to set.
//
// A client that lost a connection gets no new calls. Bun 1.3.11 counts a connection that was lost during a call as less
// busy than idle once it is back, so it sends it two calls at once, however few are running. `open` passes `onLost` to
// the client. Calls that already run on the old client have `CLOSE_TIMEOUT_SECONDS` to finish.
//
// One limit covers the wait for a slot and the work. A call that waited too long sends nothing. A call without an
// answer fails, and a new client replaces the one it used, because a silent network reports no lost connection.
export function createConnectionSlots(open: (onLost: () => void) => SQL, size: number, limitMs: number) {
  const waiting = new Set<Waiter>()
  let free = size
  let client = openNext()
  let closed = false

  function openNext(): SQL {
    const next: SQL = open(() => replace(next))
    return next
  }

  function replace(broken: SQL) {
    if (closed || client !== broken) return
    client = openNext()
    // Not at once, because the client reports a lost connection before it has dealt with it.
    queueMicrotask(() => broken.close({ timeout: CLOSE_TIMEOUT_SECONDS }).catch(() => {}))
  }

  // A waiter whose deadline came with the free slot gets no work started, and the slot goes on.
  function handOver() {
    for (const waiter of waiting) {
      waiting.delete(waiter)
      if (performance.now() < waiter.deadline) return waiter.start()
      waiter.expire()
    }
    free += 1
  }

  function use<T>(work: (client: SQL) => PromiseLike<T>): Promise<T> {
    const call = Promise.withResolvers<T>()
    let used: SQL | undefined
    const waiter: Waiter = {
      deadline: performance.now() + limitMs,
      start() {
        used = client
        Promise.resolve(used).then(work).then(call.resolve, call.reject)
      },
      expire: () => call.reject(unsent()),
    }
    const timer = setTimeout(() => {
      if (used) replace(used)
      else waiting.delete(waiter)
      call.reject(used ? unanswered() : unsent())
    }, limitMs)
    const settled = () => {
      clearTimeout(timer)
      if (used) handOver()
    }
    call.promise.then(settled, settled)

    if (free > 0) {
      free -= 1
      waiter.start()
    } else waiting.add(waiter)
    return call.promise
  }

  // Drizzle sends every statement through `unsafe`, and either awaits it or asks for its values.
  const queries = {
    unsafe: (text: string, values?: unknown[]) => ({
      values: () => use(client => client.unsafe(text, values).values()),
      then: (...handlers: Parameters<Promise<unknown>["then"]>) => use(client => client.unsafe(text, values)).then(...handlers),
    }),
  }
  return {
    use,
    client: queries as unknown as SQL,
    close() {
      closed = true
      return client.close({ timeout: CLOSE_TIMEOUT_SECONDS })
    },
  }
}

type Waiter = { deadline: number; start(): void; expire(): void }

const unsent = () =>
  new DatabaseError(OperationErrorCode.Unavailable, "No database connection was free in time. Nothing was sent.")

const unanswered = () =>
  new DatabaseError(OperationErrorCode.Unavailable, "The database did not answer in time. A write may have happened.")
