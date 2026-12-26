# API contract for clients

Everything a client needs, without the backend. Copy this folder or a single file of it.

| File | Holds |
|---|---|
| [api.d.ts](api.d.ts) | The TypeScript contract: each operation, and each schema by its name. Types only, it adds nothing to a bundle |
| [openapi.json](openapi.json) | The same contract in OpenAPI 3.1 with invented examples, for other languages and tools. A running server hands it out at `GET /api/openapi.json`, also with `bun run dev:fixtures`, which needs no database and no key |

```ts
import createClient from "openapi-fetch"
import type { paths, TicketDetail } from "./api"

const client = createClient<paths>({ baseUrl: "http://127.0.0.1:3000" })
const { data, error } = await client.GET("/api/tickets/{ticketId}", { params: { path: { ticketId } } })
const ticket: TicketDetail | undefined = data
console.log(ticket?.finding.question, error?.error.code)
```

`openapi-fetch` is a small client from the authors of the type generator. Any other client works too.

## How it stays up to date

The Zod schemas in [contracts/http](../contracts/http/index.ts) are the only definition. [zod-openapi](https://github.com/samchungy/zod-openapi) turns them into the document, and [openapi-typescript](https://openapi-ts.dev) turns the document into the types. **Do not edit the two files.**

1. A [commit hook](../.githooks/pre-commit) regenerates both whenever a commit changes the contract, and adds them to that commit. `bun install` turns the hook on, unless you have a `core.hooksPath` of your own.
2. `bun run docs:api` does the same by hand.
3. `bun run check` fails while a file is out of date, also in CI. This catches a commit that was made without the hook.

This folder is a package of its own because the type generator needs TypeScript 5, and the repository uses 7.

**What the files cannot say.** Rules that compare fields, such as "a retired Belief names its reason", are checked by the server only. Code in `web/` uses the [typed client](../docs/frontend-handoff.md), which also checks each answer.
