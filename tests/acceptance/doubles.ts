import { PULL_REQUESTS } from "../../evals/development/scenario"
import { githubDouble } from "../../scripts/github-double"
import { startSimulatedGoogle } from "../simulated-google"
import { answerAsVendor, type VendorOptions } from "../simulated-vendor"
import { ACCEPTANCE, PEOPLE } from "./people"

// SIMULATED Google, GitHub and model for the acceptance run in Docker Compose. The names of the real services lead here
// inside of its network, so the image under test runs as it is delivered. Nothing here is evidence about the real ones.

const vendor: VendorOptions = { isUrgent: true, skepticAsks: false, asked: [] }
startSimulatedGoogle({
  clientId: ACCEPTANCE.clientId,
  clientSecret: ACCEPTANCE.clientSecret,
  redirectUri: `${process.env.PUBLIC_BASE_URL}/api/auth/google/callback`,
  people: PEOPLE,
  port: 9001,
  baseUrl: "https://accounts.google.com",
})
// `beacon` is in a second repository, and the model finds nothing to record in it.
const CATALOG = { ...PULL_REQUESTS, beacon: { ...PULL_REQUESTS.uncovered, repository: "example/lighthouse", number: 7 } }
const github = githubDouble<keyof typeof CATALOG>(["webLimit", "beacon"], CATALOG)
let isModelDown = false
let githubRequests = 0

async function answer(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const host = (request.headers.get("Host") ?? "").split(":")[0]
  if (host === "accounts.google.com") {
    const inner = new Request(`http://127.0.0.1:9001${url.pathname}${url.search}`, request)
    return fetch(inner, { redirect: "manual" })
  }
  if (host === "api.github.com") {
    githubRequests++
    return github.fetch(request)
  }
  if (host === "api.deepseek.com") {
    if (isModelDown) return Response.json({ error: { message: "simulated outage" } }, { status: 503 })
    const { messages } = (await request.json()) as { messages: { role: string; content: string }[] }
    return Response.json(answerAsVendor(messages, vendor))
  }
  // For the run itself.
  if (url.pathname === "/control/calls") return Response.json({ model: vendor.asked.length, github: github.reads, githubRequests })
  if (url.pathname.startsWith("/control/merge/")) return Response.json({ merged: github.merge(url.pathname.split("/").at(-1) as keyof typeof CATALOG, new Date().toISOString()) })
  if (url.pathname === "/control/model") {
    isModelDown = url.searchParams.get("down") === "true"
    return Response.json({ isModelDown })
  }
  return Response.json({ message: `No double for ${host}${url.pathname}` }, { status: 404 })
}

const tls = { cert: Bun.file("/tls/server.pem"), key: Bun.file("/tls/server.key") }
Bun.serve({ hostname: "0.0.0.0", port: 443, tls, fetch: answer, idleTimeout: 60 })
Bun.serve({ hostname: "0.0.0.0", port: 8080, fetch: answer, idleTimeout: 60 })
console.log("The doubles answer")
