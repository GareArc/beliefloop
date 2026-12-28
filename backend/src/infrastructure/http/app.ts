import { stat } from "node:fs/promises"
import { extname, resolve, sep } from "node:path"
import { Hono } from "hono"

export type Readiness = { ready: boolean }
// `api` answers everything below `/api/`.
export type HttpAppOptions = { webDir?: string; api?: Hono }

const RESERVED_PREFIXES = ["/api", "/events"] as const

function isReservedPath(pathname: string): boolean {
  return RESERVED_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${sep}`)
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

function fileResponse(filePath: string, headOnly: boolean, cacheControl: string): Response {
  const file = Bun.file(filePath)
  const headers = new Headers({ "Content-Type": file.type || "application/octet-stream", "Cache-Control": cacheControl })
  return new Response(headOnly ? null : file, { status: 200, headers })
}

export function createHttpApp(checkReadiness: () => Promise<Readiness>, options: HttpAppOptions = {}): Hono {
  const app = new Hono()

  app.get("/readyz", async context => {
    const readiness = await checkReadiness()
    return context.json(readiness, readiness.ready ? 200 : 503)
  })

  if (options.api) app.route("/", options.api)

  if (options.webDir) {
    const root = resolve(options.webDir)
    const indexPath = resolve(root, "index.html")

    app.on(["GET", "HEAD"], "*", async context => {
      const rawPath = context.req.path
      if (isReservedPath(rawPath)) return context.notFound()

      let pathname: string
      try {
        pathname = decodeURIComponent(rawPath)
      } catch {
        return context.text("Bad Request", 400)
      }
      if (pathname.includes("\0")) return context.text("Bad Request", 400)

      const headOnly = context.req.method === "HEAD"
      const relative = pathname.replace(/^\/+/, "")
      if (relative !== "") {
        const candidate = resolve(root, relative)
        if (!isInside(root, candidate)) return context.notFound()
        if (await isRegularFile(candidate)) {
          const cache = relative.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache"
          return fileResponse(candidate, headOnly, cache)
        }
        if (relative.startsWith("assets/") || extname(relative) !== "") return context.notFound()
      }

      if (await isRegularFile(indexPath)) return fileResponse(indexPath, headOnly, "no-cache")
      return context.notFound()
    })
  }

  return app
}
