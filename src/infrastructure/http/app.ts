import { Hono } from "hono"

export type Readiness = { ready: boolean }

export function createHttpApp(checkReadiness: () => Promise<Readiness>): Hono {
  const app = new Hono()
  app.get("/readyz", async context => {
    const readiness = await checkReadiness()
    return context.json(readiness, readiness.ready ? 200 : 503)
  })
  return app
}
