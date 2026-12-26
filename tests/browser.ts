type Cookie = { value: string; path: string }

// SIMULATED. What a browser does in a sign-in: it keeps the cookies of one server, sends them back where their path
// allows it and goes where a redirect leads.
export class Browser {
  readonly cookies = new Map<string, Cookie>()
  // Every answer of the server that set one, as it was sent.
  readonly setCookies: string[] = []

  constructor(
    readonly origin: string,
    private readonly send: (request: Request) => Response | Promise<Response>,
  ) {}

  async request(path: string, { method = "GET", headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Response> {
    const { pathname } = new URL(path, this.origin)
    const cookie = [...this.cookies].filter(([, { path }]) => pathname.startsWith(path)).map(([name, { value }]) => `${name}=${value}`)
    const sent = new Headers(headers)
    if (cookie.length > 0) sent.set("Cookie", cookie.join("; "))
    if (body !== undefined) {
      sent.set("Content-Type", "application/json")
      sent.set("Origin", this.origin)
    }
    const init: RequestInit = { method, redirect: "manual", headers: sent, body: body === undefined ? null : JSON.stringify(body) }
    const response = await this.send(new Request(this.origin + path, init))
    for (const text of response.headers.getSetCookie()) this.keep(text)
    return response
  }

  // Starts a sign-in and returns the address at the provider.
  async start(returnTo?: string): Promise<URL> {
    const response = await this.request(`/api/auth/google/login${returnTo === undefined ? "" : `?returnTo=${encodeURIComponent(returnTo)}`}`)
    return new URL(response.headers.get("Location")!)
  }

  // Lets the provider answer and returns the address of the callback, which nobody has called yet.
  async answerOf(authorization: URL): Promise<URL> {
    const response = await fetch(authorization, { redirect: "manual" })
    const location = response.headers.get("Location")
    if (!location) throw new Error(`The provider answered ${response.status}: ${await response.text()}`)
    return new URL(location)
  }

  // Calls the callback and returns where the server sends the browser.
  async finish(callback: URL): Promise<string> {
    const response = await this.request(callback.pathname + callback.search)
    if (response.status !== 302) throw new Error(`The callback answered ${response.status}: ${await response.text()}`)
    return response.headers.get("Location")!
  }

  // A whole sign-in. `as` names the simulated person.
  async signIn({ as, returnTo }: { as?: string; returnTo?: string } = {}): Promise<string> {
    const authorization = await this.start(returnTo)
    if (as) authorization.searchParams.set("as", as)
    return this.finish(await this.answerOf(authorization))
  }

  private keep(text: string): void {
    this.setCookies.push(text)
    const [pair = "", ...attributes] = text.split("; ")
    const at = pair.indexOf("=")
    const valueOf = (name: string) => attributes.find(attribute => attribute.startsWith(`${name}=`))?.slice(name.length + 1)
    if (valueOf("Max-Age") === "0") this.cookies.delete(pair.slice(0, at))
    else this.cookies.set(pair.slice(0, at), { value: pair.slice(at + 1), path: valueOf("Path") ?? "/" })
  }
}
