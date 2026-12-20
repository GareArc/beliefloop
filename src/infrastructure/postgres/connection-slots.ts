import type { SQL } from "bun"
import { OperationErrorCode } from "../../../contracts"
import { DatabaseError } from "./errors"

export const CLOSE_TIMEOUT_SECONDS = 5

// Never sends more queries at once than the pool has connections. Bun 1.3.11 would otherwise put several prepared
// statements on one connection, where a query can hang forever or return rows without their last columns. Its only
// switch against that is an environment variable, which every way of starting the process would have to set.
//
// A call without an answer fails after the limit, and a new client replaces the one it used. Once connections were
// lost, every later call on a client of Bun 1.3.11 can hang.
export function createConnectionSlots(open: () => SQL, size: number, limitMs: number) {
  const waiting: (() => void)[] = []
  let free = size
  let client = open()
  let closed = false

  function replace(broken: SQL) {
    if (closed || client !== broken) return
    client = open()
    broken.close({ timeout: CLOSE_TIMEOUT_SECONDS }).catch(() => {})
  }

  async function use<T>(work: (client: SQL) => PromiseLike<T>): Promise<T> {
    if (free > 0) free -= 1
    else await new Promise<void>(resolve => waiting.push(resolve))
    const used = client
    const limit = Promise.withResolvers<never>()
    const timer = setTimeout(() => {
      replace(used)
      limit.reject(unanswered())
    }, limitMs)
    try {
      return await Promise.race([work(used), limit.promise])
    } finally {
      clearTimeout(timer)
      const next = waiting.shift()
      if (next) next()
      else free += 1
    }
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

const unanswered = () =>
  new DatabaseError(OperationErrorCode.Unavailable, "The database did not answer in time. A write may have happened.")
