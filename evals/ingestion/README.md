# Ingestion evaluation

Real-model check of the Providers in [M2](../../docs/modules.md#m2-ingestion). Run it with `bun run eval:ingestion`. It needs `docker compose up -d --wait db` and the key of the generation profile, and exits with 2 without the key. It makes one call per input, 14 in all, plus a repair call where a grounding check fails.

It admits the sanitized [publishing-defaults](../publishing-defaults/README.md) inputs on a database of its own and prints every admitted Belief with the exact bytes that each locator cites, and the profile, model and usage of each run. It judges nothing itself: compare each claim, scope, negation and locator with the cited bytes.

- The `text/markdown` and `text/x-typescript` captures go through the Text Provider as background material.
- The `text/x-diff` captures go through the Pull Request Provider. They are **synthetic** diffs, not real pull requests. Real ones are in [provider-dify](../provider-dify/README.md).
- The two publishing-defaults replies go through the Human Provider as standalone statements.
- [human-signals.json](human-signals.json) holds **invented** submissions in the [transcript convention](../../docs/architecture.md#human-interaction): an Answer to a yes/no question, a thread with two people, a standalone Teach and an ambiguous Answer that must leave nothing. The Answers target the Belief that cites line 5 of S-02.

`expectations.json` of publishing-defaults is never read here. The output holds no results to commit: put them in the pull request.
