import type { SQL } from "bun"

// Never sends more queries at once than the pool has connections. Bun 1.3.11 would otherwise put several prepared
// statements on one connection, where a query can hang forever or return rows without their last columns. Its only
// switch against that is an environment variable, which every way of starting the process would have to set.
export function createConnectionSlots(client: SQL, size: number) {
  const waiting: (() => void)[] = []
  let free = size

  async function use<T>(work: () => PromiseLike<T>): Promise<T> {
    if (free > 0) free -= 1
    else await new Promise<void>(resolve => waiting.push(resolve))
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else free += 1
    }
  }

  // Drizzle sends every statement through `unsafe`, and either awaits it or asks for its values.
  const queries = {
    unsafe: (text: string, values?: unknown[]) => ({
      values: () => use(() => client.unsafe(text, values).values()),
      then: (...handlers: Parameters<Promise<unknown>["then"]>) => use(() => client.unsafe(text, values)).then(...handlers),
    }),
  }
  return { use, client: queries as unknown as SQL }
}
