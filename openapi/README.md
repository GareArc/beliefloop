# OpenAPI document

[openapi.json](openapi.json) describes the whole HTTP API in OpenAPI 3.1, with named schemas and an invented example for every operation. It refers to no other file, so another program needs this one file and nothing of the backend.

- **From the repository:** copy `openapi/openapi.json`, or name its path.
- **From a running server:** `GET /api/openapi.json`, also with `bun run dev:fixtures`, which needs no database and no key.

For example, types for a TypeScript client:

```sh
bunx openapi-typescript openapi/openapi.json --output api.d.ts
```

**Do not edit the file.** The Zod schemas in [contracts/http](../contracts/http/index.ts) are the only definition. After a change there, run `bun run docs:api`. `bun run check` fails while the file is out of date.

**What it cannot say.** Rules that compare fields, such as "a retired Belief names its reason", are checked by the server only. Client code inside this repository uses the [typed client](../docs/frontend-handoff.md) and does not need this file.
