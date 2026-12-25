# Acceptance matrix

What shows each criterion C1–C16 of [product §11.3](product.md), with the command that produces the evidence. It serves [#38](https://github.com/GareArc/beliefloop/issues/38) and the review in [#39](https://github.com/GareArc/beliefloop/issues/39). It decides nothing: a reviewer accepts or refuses.

**Build:** `372d87d` of `mvp/integration`. The integration tests ran on `028fc0c`, which has the same product code. The comparison and the corpus ran on `41eb898`. The only product code that changed since is the search of Dream and the public reason of a refused answer. A change of the code sets the statuses it touches back to `pending`.

**This matrix is not finished.** The corpus is partial and paused by the owner's budget, the paid evaluations of single modules have not run here, and Gate 3 reports on its own.

| Status | Meaning |
|---|---|
| `passed` | The command ran on the build and its result is linked or quoted |
| `partial` | It ran, and the note says what it did not show |
| `failed` | It ran and did not meet the criterion |
| `blocked` | It could not run, and the note says why |
| `pending` | Open: it has not run on the build |

| Level | What it can show |
|---|---|
| I | Integration tests on PostgreSQL with simulated models: rules, recovery and races. Nothing about judgment |
| D | `bun run demo:walk` on the invented development scenario with real models, over HTTP only |
| G | Gate 3, the locked counterfactual group with real models. Owned by [#34](https://github.com/GareArc/beliefloop/issues/34) |
| R | The [real corpus](../evals/corpus/README.md) with real models and simulated answers |

One run of D or R is one observation, not a rate.

| ID | Has to be shown | Level and command | Evidence | Status |
|---|---|---|---|---|
| C1 Source | Two independent sources, each opened at its exact lines | I `bun test tests/integration/sources.test.ts tests/integration/ticket-trace.test.ts`; D journeys *bootstrap* and *inspect*; R `tickets.json`, field `evidence` | I: 26 passed. D: passed. No Ticket on real material yet | `passed` |
| C2 Atom | Observed, Asserted and Inferred share one shape with a checkable basis | I `bun test tests/integration/cognitive-core.test.ts tests/contract/schemas.test.ts`; R Belief counts by kind | I: 299 passed. R: 138 asserted, 157 observed, 3 inferred | `passed` |
| C3 Associations | A change retrieves related Beliefs, or the gap is named | I `bun test tests/integration/memory-retrieval.test.ts`; `bun run eval:retrieval`; G retrieval | I: 5 passed. `eval:retrieval` on `ab42d6a`: all related Beliefs among the first five hits in 9 of 10 cases, 3 of 5 in the other, none missed entirely. That space holds 12 Beliefs. R, with about 290: only 11 of 538 searches reached the team document | `partial` |
| C4 Inference | A conflict from real premises that names what is unknown, and no question where nothing differs | D *inspect*; `bun run eval:investigator`; R assessment of each question | D: passed, the conflict of the web limit was raised. R: a likely gap between rule and code was missed, and the only two questions need no person. `eval:investigator` has not run here | `partial` |
| C5 Lifecycle | A new claim, a retirement with reason and link, unchanged history | I `bun test tests/integration/lifecycle.test.ts`; D *maintain* | I: 26 passed. D: passed. Run 1 had **failed** here on `41eb898`, before the search of Dream was fixed | `passed` |
| C6 Reuse | Control, World A and World B differ only by feedback, checked for formation, retrieval, adoption and decision | G only. D *learn* shows one adoption by exact ID and is no control | G: **not passed**. One complete repetition: 44 of 58 checks passed, 8 failed, 6 had no occasion ([results](../evals/gate3/results.md)). The worlds led to different outcomes, but no feedback came through a Ticket, and the judgment in World B does not cite the feedback | `failed` |
| C7 Scope | A known exception is used in its scope and not outside | `bun run eval:investigator`; `bun run eval:skeptic`; G counterexamples | G, one repetition: the statement did not spread to an unrelated scope, and a real violation still led to a Ticket. A missing observation was not shown as unresolved. The other evaluations have not run here | `partial` |
| C8 Generality | A second scenario through the same contracts | G second scenario; R, a repository that the code does not know | R: a second repository went through the same contracts. Only a reader for a local clone was added, because this environment refuses the REST API. G has cases on other products, but it did not pass as a whole | `partial` |
| C9 Trace | From a finding to source lines, premises, feedback and old revisions | I `bun test tests/integration/ticket-trace.test.ts`; D *inspect*, *learn*, `--verify` | I: 4 passed. D: passed, and `--verify` 6 of 6 | `passed` |
| C10 Two worlds | An answer does not change what was observed | I `bun test tests/integration/finding-loop.test.ts`; the state of the observations after D | I: 6 passed. After D run 3 all 8 observations of both pull requests were still Active, read from its database. The walk has no check for it | `passed` |
| C11 Replacement | One projection rebuilt or replaced, with the same IDs and revisions | I `bun test tests/integration/memory-sync.test.ts tests/integration/memory-cutover.test.ts` | I: 9 passed | `passed` |
| C12 Real operation | Real runs with their failures and unknowns, and a marked replay | D record; `bun run demo:replay` and `demo:walk --verify`; R `usage.json` and failures | Real runs are recorded with failures and unknown counts. The replay is marked, runs without a key and passes `--verify` 6 of 6 | `passed` |
| C13 Runtime | Count and time triggers, no repeated effect, no silent overwrite, bounded fan-out | I `bun test tests/integration/dispatch*.test.ts tests/integration/transaction.test.ts` | I: 163 passed. The refusal of the provider halted dispatch in two real runs, and the interrupted tasks went back to pending | `passed` |
| C14 Projection sync | Two checkpoints, a bounded wait, a rebuild that changes no canonical ID | I `bun test tests/integration/memory-freshness.test.ts tests/integration/memory-sync.test.ts` | I: 13 passed | `passed` |
| C15 Dream | A bounded sample, a guidance check and a supported retirement with readable history | I tests of M5; D *maintain* | I: 4 passed. D: passed, with a sample of five, the guidance check and the retirement. Run 1 had **failed** at the retirement on `41eb898`. The Dream evaluation on `84881f1`, reported by the Coordinator: first run 16 of 24, with 8 failures to load the embedding model, second run 24 of 24 | `passed` |
| C16 Tickets | Priority and ordinary findings, personal read state, one resolution, reuse, Topics with a threshold and pins | I `bun test tests/integration/interaction.test.ts` and those of Topics; D *inspect* and *learn* | I: 45 passed. D: ordinary findings, read state, one resolution, reuse, a Topic from two findings on and pins passed. **No walk has shown a priority finding.** One reason was a fault: an earlier board question of the Skeptic suppressed the priority question about the same matter. It is fixed, and `finding-loop.test.ts` shows the way from the answer of the model to the inbox over HTTP. In one live run on invented cases the Investigator chose `notify` for two of its questions about a severe case. The cost cap ended that run before they were reviewed | `partial` |

## The integrated paths

| Path of [#38](https://github.com/GareArc/beliefloop/issues/38) | Command | Status |
|---|---|---|
| One-command start from a fresh clone | `bun install && docker compose up -d --wait db && bun run demo:start` | `passed` from a fresh clone, with the database already running |
| `docker compose up --build --wait` from a fresh clone | `scripts/smoke-compose.sh` | `passed` on `edcf247` and `efba0c0`, both databases, the loss of the database and a clean stop included. The proxy of the test environment needed its certificate in the build |
| A paid call from inside the container | An uploaded document over HTTP, then `GET /api/judgments` | `passed` on `edcf247`: admitted with two Beliefs after 12 s and investigated. The container needs the proxy settings and the certificate of the host here |
| Bootstrap, inspect, learn, maintain | `bun run demo:walk` | `passed` in run 3. Run 1 failed on `41eb898`, run 2 was aborted by the provider ([runs](../evals/demo/README.md#runs-with-real-models)) |
| The same records after a restart | `bun run demo:walk --verify dist/demo-walk.json` | `passed`, 6 of 6 |
| Reset that touches the demo only | `bun run demo:reset`, `bun test tests/unit/demo.test.ts` | `passed`: 8 unit tests, and used between the runs |
| Replay without a model | `bun run demo:replay` | `passed` without a key. On `edcf247` the activity **failed** for every filter, because the capture left out what Dream checked. Fixed: on `efba0c0` `--verify` passed 7 of 7, and every record that a list or a reference names could be read. The committed run still lacks the checks of Dream that changed nothing |
| Lag, competing writes, repeated delivery, interrupted publication | `bun run test:integration` | `passed`: all 46 files, run in parts |
| Duplicate and missed questions, false suppressions | [Comparison](../evals/duplicates/README.md) | `passed` as a measurement, on `41eb898`. Duplicates remain, and one finding was lost |
| 10 to 20 real pull requests | [Real corpus](../evals/corpus/README.md) | `partial`: ten admitted, two of three chosen ones investigated, nothing reviewed. Paused by the owner's budget |

## Readiness of the interface

| Part | State |
|---|---|
| Backend | The modules run together. Tests cover the rules, and the rows above say what real models showed |
| HTTP API | Every operation is served by real modules and called over HTTP in `tests/integration` |
| Harness, `/harness` | `bun run test:web` passed with two viewers on fixtures and on the replay (`efba0c0`). It is a tool and no product interface |
| Product screens | **None.** `web/src/features` is empty, `/` shows only the name, and nothing outside the harness uses the API |

## Usage and duration

Recorded per run, by model. A call that reported no tokens is counted as unknown and never as zero.

| Run | Build | Duration | Calls | Known tokens | Calls with unknown tokens |
|---|---|---|---|---|---|
| Demo run 1, failed | `41eb898` | 15 min | 191 | 1,328,635 | 2 |
| Demo run 2, aborted | `84881f1` | 2 min | 49 | 159,591 | 23 |
| Demo run 3, passed, with browser test and restart | `372d87d` | 23 min | 255 | 1,909,957 | 5 |
| Gate 3, repetition 3, complete | `2b54444`, product code of `41eb898` | 22 min | 351 | 2,735,225 | 1 |
| Comparison, final-1 | `41eb898` | 19 min | 165 | 1,219,627 | 0 |
| Comparison, final-2 | `41eb898` | 18 min | 144 | 1,132,310 | 3 |
| Corpus, intake of eleven | before integration | 9 min | 14 | 522,049 | 0 |
| Corpus, investigation, partial | `41eb898` | 20 min | 82 | 1,268,249 | 3 |

The balance of the account shows what two of them cost: demo run 3 took 0.73 USD and repetition 3 of Gate 3 took 0.86 USD. All generation is `deepseek-flash`. Embeddings are computed locally and report no tokens.
