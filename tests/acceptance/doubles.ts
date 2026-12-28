import { PULL_REQUESTS } from "../../backend/evals/development/scenario"
import { githubDouble } from "../../backend/scripts/github-double"
import { startSimulatedGoogle } from "../../backend/tests/simulated-google"
import { answerAsVendor, type VendorOptions } from "../../backend/tests/simulated-vendor"
import { streamed } from "../../backend/tests/streaming-vendor"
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
// While it is held, a call of the model gets no answer at all.
let held: Promise<void> | null = null
let letGo = () => {}
let waiting = 0
// The library of the local embedding model asks for this file whenever it loads, although the weights are mounted.
const EMBEDDING = "/repository/backend/node_modules/@huggingface/transformers/.cache/Xenova/multilingual-e5-small"
let githubRequests = 0
// How many of them brought the token.
let githubWithToken = 0
// Every answered call of a model: which key it brought and which model it named. The keys are invented.
const modelCalls: { key: number; model: string }[] = []
const PLANNERS = [["You plan a search for conflicts", "skeptic plan"], ["You plan the last check", "review plan"]] as const
// As the simulated model of tests/simulated-vendor.ts reports it.
const USAGE = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
const bearerOf = (request: Request) => request.headers.get("Authorization")?.replace(/^Bearer /i, "") ?? ""
const limits = { limit: 5000, remaining: 4990, reset: Math.floor(Date.now() / 1000) + 3600 }

const ROUTER_KEY = ACCEPTANCE.modelKeys.length - 1
const ROUTED = {
  id: ACCEPTANCE.routedModel,
  name: "Example: Small 1.5",
  context_length: 1_000_000,
  architecture: { input_modalities: ["text"], output_modalities: ["text"] },
  pricing: { prompt: "0.0000001", completion: "0.0000004" },
  top_provider: { max_completion_tokens: 65_536 },
  supported_parameters: ["max_tokens", "response_format", "tools"],
}

async function answer(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const host = (request.headers.get("Host") ?? "").split(":")[0]
  if (host === "accounts.google.com") {
    const inner = new Request(`http://127.0.0.1:9001${url.pathname}${url.search}`, request)
    return fetch(inner, { redirect: "manual" })
  }
  if (host === "api.github.com") {
    if (bearerOf(request) && bearerOf(request) !== ACCEPTANCE.githubToken) return Response.json({ message: "Bad credentials" }, { status: 401 })
    if (url.pathname === "/rate_limit") return Response.json({ resources: { core: limits }, rate: limits })
    githubRequests++
    if (bearerOf(request)) githubWithToken++
    return github.fetch(request)
  }
  if (host === "huggingface.co") {
    const [version] = [...new Bun.Glob("*/tokenizer_config.json").scanSync(EMBEDDING)]
    if (version && url.pathname.endsWith("/tokenizer_config.json")) return new Response(Bun.file(`${EMBEDDING}/${version}`))
    return Response.json({ error: "simulated: no such file" }, { status: 404 })
  }
  if (host === "api.deepseek.com" || host === "openrouter.ai") {
    if (isModelDown) return Response.json({ error: { message: "simulated outage" } }, { status: 503 })
    const key = (ACCEPTANCE.modelKeys as readonly string[]).indexOf(bearerOf(request))
    const isRouter = host === "openrouter.ai"
    // Each vendor takes its own keys only, so a key that goes to the wrong one is noticed.
    if (key < 0 || (key === ROUTER_KEY) !== isRouter) return Response.json({ error: { message: "simulated refusal of the key" } }, { status: 401 })
    // The list of models costs nothing and is no call.
    if (isRouter && url.pathname === "/api/v1/key") return Response.json({ data: { limit: 5, limit_remaining: 5, is_free_tier: false } })
    if (isRouter && url.pathname === "/api/v1/models/user") return Response.json({ data: [ROUTED] })
    if (request.method === "GET" && url.pathname.endsWith("/models")) return Response.json({ object: "list", data: ACCEPTANCE.models.map(id => ({ id, object: "model" })) })
    const { messages, model, stream } = (await request.json()) as { messages: { role: string; content: string }[]; model: string; stream?: boolean }
    modelCalls.push({ key, model })
    if (held) {
      waiting++
      await held
      return Response.json({ error: { message: "simulated: nobody waits any more" } }, { status: 503 })
    }
    // The assistant looks for nothing more and cites the first record, and one that it was not given.
    if (messages.some(({ role, content }) => role === "system" && content.includes("You prepare the answer to a question"))) {
      vendor.asked.push("assistant")
      return Response.json({ model: "served", choices: [{ message: { role: "assistant", content: '{"ready":true}' }, finish_reason: "stop" }], usage: USAGE })
    }
    if (stream) {
      vendor.asked.push("assistant")
      return streamed(["The records name a limit [[ci", "te:1", "]]. Nothing else", " is known [[cite:99]]. The list was items[1]."], { usage: USAGE })()
    }
    const answered = answerAsVendor(messages, vendor)
    // Each role plans on its own, and only the plan of a review is private.
    const planner = PLANNERS.find(([start]) => messages.some(({ role, content }) => role === "system" && content.includes(start)))
    if (planner && vendor.asked.at(-1) === "plan") vendor.asked[vendor.asked.length - 1] = planner[1]
    return Response.json(answered)
  }
  // For the run itself.
  if (url.pathname === "/control/calls") return Response.json({ model: vendor.asked.length, asked: Object.fromEntries(Object.entries(Object.groupBy(vendor.asked, role => role)).map(([role, calls]) => [role, calls!.length])), github: github.reads, githubRequests, githubWithToken, modelCalls, waiting })
  if (url.pathname.startsWith("/control/merge/")) return Response.json({ merged: github.merge(url.pathname.split("/").at(-1) as keyof typeof CATALOG, new Date().toISOString()) })
  if (url.pathname === "/control/model") {
    isModelDown = url.searchParams.get("down") === "true"
    letGo()
    held = null
    waiting = 0
    if (url.searchParams.get("hold") === "true") held = new Promise(resolve => (letGo = resolve))
    return Response.json({ isModelDown, isHeld: held !== null })
  }
  return Response.json({ message: `No double for ${host}${url.pathname}` }, { status: 404 })
}

const tls = { cert: Bun.file("/tls/server.pem"), key: Bun.file("/tls/server.key") }
Bun.serve({ hostname: "0.0.0.0", port: 443, tls, fetch: answer, idleTimeout: 60 })
Bun.serve({ hostname: "0.0.0.0", port: 8080, fetch: answer, idleTimeout: 60 })
console.log("The doubles answer")
