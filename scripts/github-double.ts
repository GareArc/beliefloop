import { PULL_REQUESTS } from "../evals/development/scenario"

export type DemoPullRequest = keyof typeof PULL_REQUESTS
const NAMES = Object.keys(PULL_REQUESTS) as DemoPullRequest[]
const headers = { "X-Simulated": "This is no GitHub. The development demo invented every answer." }

// SIMULATED. Answers the three requests of GitHub's REST API that collection makes, for the invented repository of the
// development scenario, so that the real reader and the real collection run. A pull request exists once it was merged with
// `POST /merge/<name>`, where a name is a key of `PULL_REQUESTS`.
export function serveGitHubDouble(port: number, merged: Iterable<DemoPullRequest> = []) {
  const known = new Set(merged)
  const list = () => NAMES.filter(name => known.has(name)).map(name => PULL_REQUESTS[name])
  const describe = ({ number, title, headRevision, mergedAt }: (typeof PULL_REQUESTS)[DemoPullRequest]) => ({
    number,
    title,
    base: { ref: "main" },
    head: { sha: headRevision },
    merged_at: mergedAt,
    updated_at: mergedAt,
    changed_files: 1,
  })
  const missing = () => Response.json({ message: "Not Found" }, { status: 404, headers })

  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    routes: {
      "/repos/:owner/:name/pulls": ({ params, url }) => {
        const found = list().filter(({ repository }) => repository === `${params.owner}/${params.name}`)
        if (found.length === 0) return missing()
        const page = Number(new URL(url).searchParams.get("page") ?? 1)
        return Response.json(page > 1 ? [] : found.toSorted((a, b) => b.mergedAt.localeCompare(a.mergedAt)).map(describe), { headers })
      },
      "/repos/:owner/:name/pulls/:number": request => {
        const { owner, name, number } = request.params
        const found = list().find(each => each.repository === `${owner}/${name}` && each.number === Number(number))
        if (!found) return missing()
        if (request.headers.get("Accept")?.includes("diff")) return new Response(found.diff, { headers })
        return Response.json(describe(found), { headers })
      },
      "/merge/:name": {
        POST: ({ params }) => {
          const name = params.name as DemoPullRequest
          if (!NAMES.includes(name)) return missing()
          known.add(name)
          return Response.json({ merged: PULL_REQUESTS[name].number, repository: PULL_REQUESTS[name].repository }, { headers })
        },
      },
    },
    fetch: missing,
  })
}
