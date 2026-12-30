import { PULL_REQUESTS } from "../evals/development/scenario"

export type DemoPullRequest = keyof typeof PULL_REQUESTS
type PullRequest = { [K in keyof (typeof PULL_REQUESTS)["webLimit"]]: (typeof PULL_REQUESTS)["webLimit"][K] extends number ? number : string }
const headers = { "X-Simulated": "This is no GitHub. The development demo invented every answer." }

// SIMULATED. Answers the requests of GitHub's REST API that this server makes, for the invented repositories of the
// development scenario, so that the real reader and the real collection run. A pull request exists once it was merged.
export function githubDouble<Name extends string = DemoPullRequest>(merged: Iterable<Name> = [], catalog = PULL_REQUESTS as unknown as Record<Name, PullRequest>) {
  const names = Object.keys(catalog) as Name[]
  const known = new Map<Name, string>([...merged].map(name => [name, catalog[name].mergedAt]))
  const list = () => names.filter(name => known.has(name)).map(name => ({ ...catalog[name], mergedAt: known.get(name)! }))
  const describe = ({ repository, number, title, headRevision, mergedAt }: ReturnType<typeof list>[number]) => ({
    number,
    title,
    state: "closed",
    base: { ref: "main", sha: `base-of-${headRevision}`, repo: { full_name: repository } },
    head: { sha: headRevision },
    merged_at: mergedAt,
    updated_at: mergedAt,
    changed_files: 1,
  })
  const shown = () => [...new Set(list().map(({ repository }) => repository))].toSorted()
  const describeRepository = (repository: string) => ({ full_name: repository, default_branch: "main", private: false, visibility: "public", archived: false })
  const missing = () => Response.json({ message: "Not Found" }, { status: 404, headers })
  // How often a diff was asked for.
  const reads: Record<string, number> = {}

  return {
    reads,
    // Without a time it was merged when the scenario says.
    merge(name: Name, at?: string): number | null {
      if (!names.includes(name)) return null
      known.set(name, at ?? catalog[name].mergedAt)
      return catalog[name].number
    },
    fetch(request: Request): Response {
      const { pathname, searchParams } = new URL(request.url)
      if (pathname === "/user") return Response.json({ login: "example-reader", type: "User" }, { headers })
      if (pathname === "/user/repos") return Response.json(Number(searchParams.get("page") ?? 1) === 1 ? shown().map(describeRepository) : [], { headers })
      const inspected = pathname.match(/^\/repos\/([^/]+\/[^/]+)$/)?.[1]
      if (inspected) return shown().includes(inspected) ? Response.json(describeRepository(inspected), { headers }) : missing()
      const [, repository, number] = pathname.match(/^\/repos\/([^/]+\/[^/]+)\/pulls(?:\/(\d+))?$/) ?? []
      const found = list().filter(each => each.repository === repository)
      if (!repository || found.length === 0) return missing()
      if (number === undefined) {
        const isFirst = Number(searchParams.get("page") ?? 1) === 1
        return Response.json(isFirst ? found.toSorted((a, b) => b.mergedAt.localeCompare(a.mergedAt)).map(describe) : [], { headers })
      }
      const one = found.find(each => each.number === Number(number))
      if (!one) return missing()
      if (!request.headers.get("Accept")?.includes("diff")) return Response.json(describe(one), { headers })
      const key = `${repository}#${number}`
      reads[key] = (reads[key] ?? 0) + 1
      return new Response(one.diff, { headers })
    },
  }
}

// Serves it. `POST /merge/<name>` merges a pull request, where the name is a key of `PULL_REQUESTS`.
export function serveGitHubDouble(port: number, merged: Iterable<DemoPullRequest> = []) {
  const github = githubDouble(merged)
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(request) {
      const name = new URL(request.url).pathname.match(/^\/merge\/(.+)$/)?.[1] as DemoPullRequest | undefined
      if (request.method !== "POST" || !name) return github.fetch(request)
      const number = github.merge(name)
      if (number === null) return Response.json({ message: "Not Found" }, { status: 404, headers })
      return Response.json({ merged: number, repository: PULL_REQUESTS[name].repository }, { headers })
    },
  })
}
