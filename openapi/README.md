# API contract for clients

Everything a client needs, without the backend. Copy this folder, or a single file if you only want the document or the types. It is TypeScript source without any dependency, for a browser, Node or Bun. A project without the types of a browser adds `"DOM"` to its `lib`.

| File | Holds |
|---|---|
| [index.ts](index.ts) | The SDK: a function for each operation and a type for each schema, by their names in the contract |
| [sdk/types.gen.ts](sdk/types.gen.ts) | Only the types. It imports nothing and adds nothing to a bundle |
| [openapi.json](openapi.json) | The same contract in OpenAPI 3.1 with invented examples, for other languages and tools. A running server hands it out at `GET /api/openapi.json`, also with `bun run dev:fixtures`, which needs no database and no key |

## Use it

```ts
import { createClient, getTicket, type TicketDetail } from "@beliefloop/api"

const client = createClient({ baseUrl: "http://127.0.0.1:3000" })
const { data, error, response } = await getTicket({ client, path: { ticketId: "ticket-1" } })
const ticket: TicketDetail | undefined = data
if (!response) console.log("Nobody answered, or the request was cancelled", error)
else if (error) console.log(response.status, error.error.code, error.error.retryable)
else console.log(ticket?.finding.question)
```

| To | Do |
|---|---|
| Set the address, headers or `fetch` once | `createClient({ baseUrl, headers, fetch })`. Without `client` a function calls the origin of the page. `client.setConfig` changes that one |
| Sign in | In a browser nothing: it sends the session cookie to the same origin. Elsewhere, send it yourself: `createClient({ baseUrl, headers: { Cookie: "beliefloop_session=…" } })`. Do not use `auth` for it: that leaves out the operations that need no session, so `signOut` would answer 204 and end nothing. The four steps of the sign-in and setup that answer with a redirect are for the browser to navigate to and not for a call. [How the sign-in works](../docs/frontend-handoff.md#sign-in-roles-and-errors) |
| Handle a refusal | `error` is the body of the contract. With `throwOnError: true` it is thrown instead, and `data` is always there |
| Tell a lost connection | `response` is undefined, and `error` is what `fetch` threw. A proxy that answers something else than JSON gives its text as `error` |
| Cancel | Pass `signal`. The `error` is then an `AbortError` |
| Call it from another origin | Not possible, there is no CORS. Put both behind one address, for example with a dev proxy |

The types are not checked while the program runs. Code in `web/` uses the [typed client](../docs/frontend-handoff.md#hooks), which also checks each answer against the schemas.

**An operation that answers with server-sent events** sends its request once and hands out each event as it arrives. So far this is `askAssistant`. Leave the loop or abort `signal` to stop reading: the answer is still written and stored. If the connection breaks, the loop throws. Then read the conversation and do not ask again, because a question costs money.

```ts
import { askAssistant, createClient } from "@beliefloop/api"

const client = createClient({ baseUrl: "http://127.0.0.1:3000" })
const { data: events, error } = await askAssistant({ client, path: { conversationId: "conversation-1" }, body: { text: "Is there a limit?" } })
if (events) for await (const event of events) console.log(event.type === "delta" ? event.text : event.type)
else console.log(error.error.code)
```

**With TanStack Query** or anything else that expects a promise which rejects:

```ts
import { listFindings } from "@beliefloop/api"
import { useQuery } from "@tanstack/react-query"

export const useOpenFindings = () =>
  useQuery({
    queryKey: ["findings", "open"],
    queryFn: async ({ signal }) => (await listFindings({ query: { status: "open" }, signal, throwOnError: true })).data,
  })
```

## How it stays up to date

The Zod schemas in [contracts/http](../contracts/http/index.ts) are the only definition. [zod-openapi](https://github.com/samchungy/zod-openapi) turns them into the document, and [Hey API](https://heyapi.dev) turns the document into `sdk/`. **Do not edit `openapi.json` or `sdk/`.** What is written by hand is `index.ts`, the [settings of the generator](openapi-ts.config.ts) and [stream.ts](stream.ts), because a generated stream sends its request again after a lost connection and drops the reason of a refusal. A new operation that answers with events needs one line in `index.ts`, and a test fails without it.

Nobody has to think of it:

1. **On a commit.** A [hook](../.githooks/pre-commit) regenerates everything whenever a commit changes the contract, and adds it to that commit. `bun install` in `backend/` turns it on, unless you have a `core.hooksPath` of your own.
2. **On a pull request.** A [workflow](../.github/workflows/api-contract.yml) regenerates it again and commits a difference to the branch. This covers a rebase, a merge and a machine without the hook. Pull before you go on if it did.
3. **As a last check,** `bun run check` in `backend/` fails while a file is out of date, also in CI.

**A merge conflict in these files:** resolve the contract only, and commit whatever stands in the generated files. They are written anew. `bun install && bun run docs:api` in `backend/` does it by hand.

[The web client](../web/src/api/client.ts) sends its requests with this SDK too. This folder is a package of its own so that a client needs nothing else of the repository, and because the generator needs TypeScript 6 to run while the projects use 7. To use it you need no generator: `web/` links the folder and installs nothing of it. The backend owns the generation, so it installs the generator, and its lockfile holds the version. The SDK compiles with both. `overrides` in [its package.json](../backend/package.json) replaces three dependencies of the generator that have known vulnerabilities. Remove each one as soon as the generator asks for a repaired version.

**What the files cannot say.** Rules that compare fields, such as "a retired Belief names its reason", are checked by the server only.

## Coming from `api.d.ts`

The names of the schemas are unchanged. The rest has moved:

| Before | Now |
|---|---|
| `import type { TicketDetail } from "./api"` | `import type { TicketDetail } from "@beliefloop/api"`, or from `./sdk/types.gen` for the types alone |
| `createClient<paths>({ baseUrl })` of `openapi-fetch` | `createClient({ baseUrl })` of this package |
| `client.GET("/api/tickets/{ticketId}", { params: { path, query }, body })` | `getTicket({ client, path, query, body })` |
| `operations["getTicket"]["responses"][200]["content"]["application/json"]` | `GetTicketResponse`, or `GetTicketResponses[200]` |
| `operations["getTicket"]["parameters"]`, `["requestBody"]` | `GetTicketData["path"]`, `["query"]`, `["body"]` |
| `components["schemas"]["TicketDetail"]` | `TicketDetail` |
| `ResponseErrorConflict` and its like | `ApiFailure`, or by status `ResolveTicketErrors[409]` |
| A lost connection rejects | It is an `error` without a `response`. It rejects only with `throwOnError: true` |
| 204 gives `data: undefined` | `data: {}` |
| `notShown` and the coverage of a search are arrays | They are tuples, because the contract fixes their length |
