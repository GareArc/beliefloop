import { createHash, createSign, generateKeyPairSync, randomUUID } from "node:crypto"

// SIMULATED. An OpenID Connect issuer in the place of Google, with real RS256 signatures. It proves how the server treats
// what Google may answer, and nothing about Google itself or a real client.

export type SimulatedPerson = {
  sub: string
  email: string
  name?: string
  picture?: string
  // Google Workspace. A private account has none.
  hd?: string
  email_verified?: boolean
}

// What goes wrong with the next sign-ins, until it is set back to null.
export type Misbehaviour = {
  // Replaces claims of the ID token. Undefined leaves one out.
  claims?: Record<string, unknown>
  // Signs with a key that the issuer does not publish, under the ID of the one that it does.
  forged?: boolean
  // An unsigned token.
  unsigned?: boolean
  // Changes the claims after they were signed.
  altered?: Record<string, unknown>
  // The person declines, or Google ends the sign-in.
  error?: string
  // These requests get no answer, start one and never end it, or get a server error.
  endpoint?: "discovery" | "token" | "jwks"
  failure?: "silent" | "stalled" | "error"
}

export type SimulatedGoogleOptions = {
  clientId: string
  clientSecret: string
  // The registered address. Any other one is refused, as Google does.
  redirectUri: string
  people: Record<string, SimulatedPerson>
  // Zero takes a free one.
  port?: number
  hostname?: string
  // How others reach it, if that is not `http://<hostname>:<port>`. It is the issuer.
  baseUrl?: string
}

type Grant = { clientId: string; person: SimulatedPerson; nonce: string; challenge: string; redirectUri: string }

const KEY_ID = "simulated-key"
const keys = () => generateKeyPairSync("rsa", { modulusLength: 2048 })
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
const oauthError = (error: string, status = 400) => Response.json({ error }, { status })

// Who signs in: `as=<name>` in the address of the authorization, or else the next name that was queued, or else the first
// person.
export function startSimulatedGoogle(options: SimulatedGoogleOptions) {
  const { clientId, clientSecret, redirectUri, people, port = 0, hostname = "127.0.0.1" } = options
  const published = keys()
  const unpublished = keys()
  const grants = new Map<string, Grant>()
  // Every client that is registered, with its present secret.
  const clients = new Map([[clientId, clientSecret]])
  const queued: string[] = []
  // Everything that must never stand in a log or a database.
  const issued: string[] = []
  const requests: string[] = []
  let misbehaviour: Misbehaviour | null = null

  function idTokenOf({ clientId, person, nonce }: Grant): string {
    const { claims, altered, forged, unsigned } = misbehaviour ?? {}
    const now = Math.floor(Date.now() / 1000)
    const payload = { iss: issuer, aud: clientId, azp: clientId, iat: now, exp: now + 3600, nonce, email_verified: true, ...person, ...claims }
    const header = encode({ alg: unsigned ? "none" : "RS256", kid: KEY_ID, typ: "JWT" })
    const signature = createSign("RSA-SHA256").update(`${header}.${encode(payload)}`).sign((forged ? unpublished : published).privateKey, "base64url")
    return `${header}.${encode({ ...payload, ...altered })}.${unsigned ? "" : signature}`
  }

  function authorize(query: URLSearchParams): Response {
    const wrong = [
      !clients.has(query.get("client_id") ?? "") && "client_id",
      query.get("redirect_uri") !== redirectUri && "redirect_uri",
      query.get("response_type") !== "code" && "response_type",
      query.get("scope") !== "openid email profile" && "scope",
      query.get("code_challenge_method") !== "S256" && "code_challenge_method",
      ...["state", "nonce", "code_challenge"].map(name => !query.get(name) && name),
    ].filter(Boolean)
    if (wrong.length > 0) return new Response(`Error 400: ${wrong.join(", ")}`, { status: 400 })
    const answer = new URL(redirectUri)
    answer.searchParams.set("state", query.get("state")!)
    answer.searchParams.set("iss", issuer)
    if (misbehaviour?.error) {
      answer.searchParams.set("error", misbehaviour.error)
      return Response.redirect(answer.href, 302)
    }
    const name = query.get("as") ?? queued.shift() ?? Object.keys(people)[0]!
    const person = people[name]
    if (!person) return new Response(`There is no simulated person ${name}`, { status: 400 })
    const code = `code/${randomUUID()}`
    issued.push(code)
    grants.set(code, { clientId: query.get("client_id")!, person, nonce: query.get("nonce")!, challenge: query.get("code_challenge")!, redirectUri })
    // Google adds these too.
    for (const [key, value] of Object.entries({ code, scope: "email profile openid", authuser: "0", prompt: "none", ...(person.hd && { hd: person.hd }) })) answer.searchParams.set(key, value)
    return Response.redirect(answer.href, 302)
  }

  function exchange(form: URLSearchParams): Response {
    // The client first, and then the code, so an invented code tells whether the client is right.
    const client = form.get("client_id") ?? ""
    if (!clients.has(client) || form.get("client_secret") !== clients.get(client)) return oauthError("invalid_client", 401)
    const code = form.get("code") ?? ""
    const grant = grants.get(code)
    // A code works once.
    grants.delete(code)
    const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url")
    if (!grant || grant.clientId !== client || form.get("grant_type") !== "authorization_code" || form.get("redirect_uri") !== grant.redirectUri || challenge !== grant.challenge) return oauthError("invalid_grant")
    const tokens = { access_token: `access-${randomUUID()}`, id_token: idTokenOf(grant), token_type: "Bearer", expires_in: 3599, scope: "openid email profile" }
    issued.push(tokens.access_token, tokens.id_token)
    return Response.json(tokens)
  }

  const discovery = () =>
    Response.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    })

  const jwks = () => Response.json({ keys: [{ ...published.publicKey.export({ format: "jwk" }), kid: KEY_ID, use: "sig", alg: "RS256" }] })

  const failureOf = (failure: Misbehaviour["failure"]): Response | Promise<Response> => {
    if (failure === "error") return new Response("Service unavailable", { status: 503 })
    if (failure === "silent") return new Promise<Response>(() => {})
    const start = (controller: ReadableStreamDefaultController) => controller.enqueue(new TextEncoder().encode("{"))
    return new Response(new ReadableStream({ start }), { headers: { "Content-Type": "application/json" } })
  }

  const ENDPOINTS: Record<string, { name: string; answer(request: Request, url: URL): Response | Promise<Response> }> = {
    "GET /.well-known/openid-configuration": { name: "discovery", answer: discovery },
    "GET /authorize": { name: "authorize", answer: (_, url) => authorize(url.searchParams) },
    "POST /token": { name: "token", answer: async request => exchange(new URLSearchParams(await request.text())) },
    "GET /jwks": { name: "jwks", answer: jwks },
  }

  const server = Bun.serve({
    port,
    hostname,
    idleTimeout: 0,
    fetch(request) {
      const url = new URL(request.url)
      const endpoint = ENDPOINTS[`${request.method} ${url.pathname}`]
      if (!endpoint) return new Response("Not found", { status: 404 })
      requests.push(endpoint.name)
      return misbehaviour?.endpoint === endpoint.name ? failureOf(misbehaviour.failure) : endpoint.answer(request, url)
    },
  })
  const issuer = options.baseUrl ?? `http://${hostname}:${server.port}`

  return {
    issuer,
    issued,
    requests,
    // The next sign-ins without `as` take these people, one each.
    queue: (...names: string[]) => void queued.push(...names),
    // Adds a client, or gives a known one another secret, as an operator does in the console of Google.
    register: (id: string, secret: string) => void clients.set(id, secret),
    misbehave: (next: Misbehaviour | null) => void (misbehaviour = next),
    // Cuts the connections. Its promise would wait for requests that never get an answer.
    stop: () => void server.stop(true).catch(() => {}),
  }
}
export type SimulatedGoogle = ReturnType<typeof startSimulatedGoogle>
