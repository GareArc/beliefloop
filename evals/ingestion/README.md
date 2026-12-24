# Ingestion evaluation

Real-model check of the Providers in [M2](../../docs/modules.md#m2-ingestion). Run it with `bun run eval:ingestion`. It needs `docker compose up -d --wait db` and the key of the generation profile, and exits with 2 without the key. It makes one call per input, 15 in all, plus a repair call where a grounding check fails.

It admits the sanitized [publishing-defaults](../publishing-defaults/README.md) inputs on a database of its own and prints every admitted Belief with the exact bytes that each locator cites, and the profile, model and usage of each run. It judges nothing itself: compare each claim, scope, negation and locator with the cited bytes.

- The `text/markdown` and `text/x-typescript` captures go through the Text Provider as background material.
- The `text/x-diff` captures go through the Pull Request Provider. They are **synthetic** diffs, not real pull requests. Real ones are in [provider-dify](../provider-dify/README.md).
- The two publishing-defaults replies go through the Human Provider as standalone statements: a Teach of one turn each.
- [human-signals.json](human-signals.json) holds **invented** typed submissions (`turns` of `{ speaker, text }`, see [Human interaction](../../docs/architecture.md#human-interaction)): a confirmed "Yes." to a yes/no question, a confirmation that settles a disagreement, a thread with two people, a standalone Teach and an uncertain final turn that must leave nothing. The first two and the last name a `reviewId`, the [transitional](../../docs/architecture.md#contract-gaps-after-t11) form that the fixture note calls an Answer with a Final Resolution. They target the Belief that cites line 5 of S-02.
- Each fixture carries `expect`: the admission status, the Belief count where it is certain, and whether every Belief must also cite an earlier turn. The output lists each check under `expectations`. These are regression checks of structure; whether a claim is faithful is still judged by reading it. [fixtures.ts](fixtures.ts) loads them for this script and the unit tests.

`expectations.json` of publishing-defaults is never read here. The output holds no results to commit: put them in the pull request.
