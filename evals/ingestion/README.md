# Ingestion evaluation

Real-model check of the Providers in [M2](../../docs/modules.md#m2-ingestion). Run it with `bun run eval:ingestion`. It needs `docker compose up -d --wait db` and the key of the generation profile, and exits with 2 without the key. It costs about a dozen model calls.

It admits the sanitized [publishing-defaults](../publishing-defaults/README.md) inputs on a database of its own and prints every admitted Belief with the exact bytes that each locator cites, and the model usage of each run. It judges nothing itself: compare each claim, scope, negation and locator with the cited bytes.

- The `text/markdown` and `text/x-typescript` captures go through the Text Provider as background material.
- The `text/x-diff` captures go through the Pull Request Provider. They are **synthetic** diffs, not real pull requests.
- Two replies go through the Human Provider as Teach signals. `inputs.json` adds an invented reply that makes no claim and must leave nothing.

`expectations.json` of publishing-defaults is never read here. The output holds no results to commit: put them in the pull request.
