# Acceptance matrix

What shows each criterion C1–C16 of [product §11.3](product.md), with the command that produces the evidence. It serves [#38](https://github.com/GareArc/beliefloop/issues/38) and the review in [#39](https://github.com/GareArc/beliefloop/issues/39). It decides nothing: a reviewer accepts or refuses.

**Build:** not recorded yet. Every status below belongs to that one SHA. A change of the code sets the statuses it touches back to `pending`.

| Status | Meaning |
|---|---|
| `passed` | The command ran on the build and its result is linked or quoted |
| `partial` | It ran, and the note says what it did not show |
| `failed` | It ran and did not meet the criterion |
| `blocked` | It could not run, and the note says why |
| `pending` | It has not run on the build |

| Level | What it can show |
|---|---|
| I | Integration tests on PostgreSQL with simulated models: rules, recovery and races. Nothing about judgment |
| D | `bun run demo:walk` on the invented development scenario with real models, over HTTP only |
| G | Gate 3, the locked counterfactual group with real models. Owned by [#34](https://github.com/GareArc/beliefloop/issues/34) |
| R | The [real corpus](../evals/corpus/README.md) with real models and simulated answers |

One run of D or R is one observation, not a rate.

| ID | Has to be shown | Level and command | Evidence | Status |
|---|---|---|---|---|
| C1 Source | Two independent sources, each opened at its exact lines | I `bun test tests/integration/sources.test.ts tests/integration/ticket-trace.test.ts`; D journeys *bootstrap* and *inspect*; R `tickets.json`, field `evidence` | | `pending` |
| C2 Atom | Observed, Asserted and Inferred share one shape with a checkable basis | I `bun test tests/integration/cognitive-core.test.ts tests/contract/schemas.test.ts`; R Belief counts by kind | | `pending` |
| C3 Associations | A change retrieves related Beliefs, or the gap is named | I `bun test tests/integration/memory-retrieval.test.ts`; `bun run eval:retrieval`; G retrieval | | `pending` |
| C4 Inference | A conflict from real premises that names what is unknown, and no question where nothing differs | D *inspect*; `bun run eval:investigator`; R assessment of each question | | `pending` |
| C5 Lifecycle | A new claim, a retirement with reason and link, unchanged history | I `bun test tests/integration/lifecycle.test.ts`; D *maintain* | | `pending` |
| C6 Reuse | Control, World A and World B differ only by feedback, checked for formation, retrieval, adoption and decision | G only. D *learn* shows one adoption by exact ID and is no control | | `pending` |
| C7 Scope | A known exception is used in its scope and not outside | `bun run eval:investigator`; `bun run eval:skeptic`; G counterexamples | | `pending` |
| C8 Generality | A second scenario through the same contracts | G second scenario; R, a repository that the code does not know | | `pending` |
| C9 Trace | From a finding to source lines, premises, feedback and old revisions | I `bun test tests/integration/ticket-trace.test.ts`; D *inspect*, *learn*, `--verify` | | `pending` |
| C10 Two worlds | An answer does not change what was observed | I `bun test tests/integration/finding-loop.test.ts`; D *learn*: the observations of the pull request stay Active | | `pending` |
| C11 Replacement | One projection rebuilt or replaced, with the same IDs and revisions | I `bun test tests/integration/memory-sync.test.ts tests/integration/memory-cutover.test.ts` | | `pending` |
| C12 Real operation | Real runs with their failures and unknowns, and a marked replay | D record; `bun run demo:replay` and `demo:walk --verify`; R `usage.json` and failures | | `pending` |
| C13 Runtime | Count and time triggers, no repeated effect, no silent overwrite, bounded fan-out | I `bun test tests/integration/dispatch*.test.ts tests/integration/transaction.test.ts` | | `pending` |
| C14 Projection sync | Two checkpoints, a bounded wait, a rebuild that changes no canonical ID | I `bun test tests/integration/memory-freshness.test.ts tests/integration/memory-sync.test.ts` | | `pending` |
| C15 Dream | A bounded sample, a guidance check and a supported retirement with readable history | I tests of M5; D *maintain* | | `pending` |
| C16 Tickets | Priority and ordinary findings, personal read state, one resolution, reuse, Topics with a threshold and pins | I `bun test tests/integration/interaction.test.ts` and those of Topics; D *inspect* and *learn* | | `pending` |

## The integrated paths

| Path of [#38](https://github.com/GareArc/beliefloop/issues/38) | Command | Status |
|---|---|---|
| One-command start from a fresh clone | `bun install && docker compose up -d --wait db && bun run demo:start` | `pending` |
| Bootstrap, inspect, learn, maintain | `bun run demo:walk` | `pending` |
| The same records after a restart | `bun run demo:walk --verify dist/demo-walk.json` | `pending` |
| Reset that touches the demo only | `bun run demo:reset`, `bun test tests/unit/demo.test.ts` | `pending` |
| Replay without a model | `bun run demo:replay` | `pending` |
| Lag, competing writes, repeated delivery, interrupted publication | `bun run test:integration` | `pending` |
| Duplicate and missed questions, false suppressions | [Comparison](../evals/duplicates/README.md) | `pending` |
| 10 to 20 real pull requests | [Real corpus](../evals/corpus/README.md) | `pending` |

## Usage and duration

Recorded per run, by model. A call that reported no tokens is counted as unknown and never as zero.

| Run | Build | Duration | Calls | Known tokens | Calls with unknown tokens |
|---|---|---|---|---|---|
