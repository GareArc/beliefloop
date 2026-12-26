import { AsyncLocalStorage } from "node:async_hooks"
import type { RequestScope } from "../../shared/request-scope"

// One random ID for everything that one request does, whichever service does it. Nobody passes it on, and no client can
// choose it.
export function createRequestScope(): RequestScope {
  const storage = new AsyncLocalStorage<string>()
  return {
    run: work => storage.run(crypto.randomUUID(), work),
    id: () => storage.getStore() ?? null,
  }
}
