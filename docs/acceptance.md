# Acceptance matrix

What shows each criterion C1–C16 of [product §11.3](product.md), with the command that produces the evidence. It serves [#38](https://github.com/GareArc/beliefloop/issues/38) and the review in [#39](https://github.com/GareArc/beliefloop/issues/39). It decides nothing: a reviewer accepts or refuses.

**Build:** the product code of `2ad6edb` on `mvp/integration`. Three repairs lie between it and `a17d288`: the lines of a change among the evidence of a question, general permissions, and the comparison of questions. Later commits change documents, evaluations and scripts only. Results from an earlier build name it and are historical: they say what happened then. A change of the code sets the statuses it touches back to `pending`.

**History.** Every result here is from a build before Beliefs got one permanent identity without revisions, and before each database got one baseline migration. The results say what those builds showed. None of them has been repeated on the present model.

**This matrix is not finished.** The corpus is partial and paused by the owner's budget, and Gate 3 has not passed.

Commands and paths are those of the build that was tested. Today they run in `backend/`, apart from [a few](development.md#if-you-have-an-older-checkout).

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
| R | The [real corpus](../backend/evals/corpus/README.md) with real models and simulated answers |

One run of D or R is one observation, not a rate.

| ID | Has to be shown | Level and command | Evidence | Status |
|---|---|---|---|---|
| C1 Source | Two independent sources, each opened at its exact lines | I `bun test tests/integration/sources.test.ts tests/integration/ticket-trace.test.ts`; D journeys *bootstrap* and *inspect*; R `tickets.json`, field `evidence` | I: 26 passed. D: passed. No Ticket on real material yet | `passed` |
| C2 Atom | Observed, Asserted and Inferred share one shape with a checkable basis | I `bun test tests/integration/cognitive-core.test.ts tests/contract/schemas.test.ts`; R Belief counts by kind | I: 299 passed. R: 138 asserted, 157 observed, 3 inferred | `passed` |
| C3 Associations | A change retrieves related Beliefs, or the gap is named | I `bun test tests/integration/memory-retrieval.test.ts`; `bun run eval:retrieval`; G retrieval | I: 5 passed. `eval:retrieval` on `ab42d6a`: all related Beliefs among the first five hits in 9 of 10 cases, 3 of 5 in the other, none missed entirely. That space holds 12 Beliefs. R, with about 290: only 11 of 538 searches reached the team document | `partial` |
| C4 Inference | A conflict from real premises that names what is unknown, and no question where nothing differs | D *inspect*; `bun run eval:skeptic`, `scripts/eval-investigator-outcomes.ts`; R assessment of each question | D: passed, the conflict of the web limit was raised. Development cases with the present wording, one run each: `eval:skeptic` 30 of 30 prepared reviews as expected, every expected finding published and no needless question. Outcomes: 23 of 26 older Seeds as expected, as before, with one needless question that four more attempts did not repeat. G: a difference that nobody explained was raised in the first two of three groups and missed in the last, where a general record allows either behavior. The wording was repaired after that, and invented cases of this kind are now asked and approved. No gate has run on it. R on `41eb898`: a likely gap between rule and code was missed | `partial` |
| C5 Lifecycle | A new claim, a retirement with reason and link, unchanged history | I `bun test tests/integration/lifecycle.test.ts`; D *maintain* | I: 26 passed. D: passed. Run 1 had **failed** here on `41eb898`, before the search of Dream was fixed | `passed` |
| C6 Reuse | Control, World A and World B differ only by feedback, checked for formation, retrieval, adoption and decision | G only. D *learn* shows one adoption by exact ID and is no control | G: **not passed**, in no group. The known group as a [regression](../backend/evals/gate3/regression.md): 50 passed, 8 failed, before the changes 44, 8 and 6 not judged ([historical](../backend/evals/gate3/results.md)). A [new group](../backend/evals/gate3/new-group.md): 50 passed, 8 failed. After a repair, a [second new group](../backend/evals/gate3/new-group-2.md): 42 passed, 10 failed, 6 not judged. In the first two every feedback came from a resolved Ticket, and World B passed as a whole in one of them. In the last nobody was asked before the feedback, so it shows nothing about the path from a Ticket | `failed` |
| C7 Scope | A known exception is used in its scope and not outside | `bun run eval:skeptic`; G counterexamples | G, three groups with one run each: the feedback did not spread to an unrelated scope in any, a missing observation ended as unresolved without a question in all, and people were asked about each real violation. In the last group the judgment of the change itself missed the feedback, and a later step found it. In two groups the written reason for the missing observation is only partly the right one | `partial` |
| C8 Generality | A second scenario through the same contracts | G second scenario; R, a repository that the code does not know | R: a second repository went through the same contracts. Only a reader for a local clone was added, because this environment refuses the REST API. G used three invented organizations with one code and one set of prompts, but no group passed as a whole | `partial` |
| C9 Trace | From a finding to source lines, premises, feedback and the state that each run saw | I `bun test tests/integration/ticket-trace.test.ts`; D *inspect*, *learn*, `--verify` | I: 4 passed, and 3 of `change-evidence.test.ts` for the lines of a change. D: passed, `--verify` 7 of 7, and all 8 published questions lead to the lines that they rest on | `passed` |
| C10 Two worlds | An answer does not change what was observed | I `bun test tests/integration/finding-loop.test.ts`; the state of the observations after D | I: 6 passed. After D run 3 (`372d87d`) all 8 observations of both pull requests were still Active, read from its database. The walk has no check for it | `passed` |
| C11 Replacement | One projection rebuilt or replaced, with the same IDs | I `bun test tests/integration/memory-sync.test.ts tests/integration/memory-cutover.test.ts` | I: 9 passed | `passed` |
| C12 Real operation | Real runs with their failures and unknowns, and a marked replay | D record; `bun run demo:replay` and `demo:walk --verify`; R `usage.json` and failures | Real runs are recorded with failures and unknown counts. The replay is marked, runs without a key and passes `--verify` 7 of 7 | `passed` |
| C13 Runtime | Count and time triggers, no repeated effect, no silent overwrite, bounded fan-out | I `bun test tests/integration/dispatch*.test.ts tests/integration/transaction.test.ts` | I: 163 passed. The refusal of the provider halted dispatch in two real runs, and the interrupted tasks went back to pending | `passed` |
| C14 Projection sync | Two checkpoints, a bounded wait, a rebuild that changes no canonical ID | I `bun test tests/integration/memory-freshness.test.ts tests/integration/memory-sync.test.ts` | I: 13 passed | `passed` |
| C15 Dream | A bounded sample, a guidance check and a supported retirement with readable history | I tests of M5; D *maintain* | I: 4 passed. D: passed, with a sample of five, the guidance check and the retirement. Run 1 had **failed** at the retirement on `41eb898`. The Dream evaluation on `84881f1`, reported by the Coordinator: first run 16 of 24, with 8 failures to load the embedding model, second run 24 of 24 | `passed` |
| C16 Tickets | Priority and ordinary findings, personal read state, one resolution, reuse, Topics with a threshold and pins | I `bun test tests/integration/interaction.test.ts` and those of Topics; D *inspect* and *learn* | I: 45 passed. D: ordinary findings, read state, one resolution, reuse, a Topic from two findings on and pins passed. Priority: run 5 published one over the whole path, after the check of the walk. A separate live run on `a17d288`, over HTTP with one invented severe change, did: the Investigator chose `notify`, the final review approved it, and it reached the inbox with a Trace to the changed lines and the rule. The browser test then passed on it with two viewers, a comment, one resolution and the refusal of a late comment. The same matter also stood on the board twice. One run | `passed` |

## The integrated paths

| Path of [#38](https://github.com/GareArc/beliefloop/issues/38) | Command | Status |
|---|---|---|
| One-command start from a fresh clone | `bun install && docker compose up -d --wait db && bun run demo:start` | `passed` from a fresh clone, with the database already running |
| `docker compose up --build --wait` from a fresh clone | `scripts/smoke-compose.sh` | `passed` on `edcf247`, `efba0c0` and the head of [#80](https://github.com/GareArc/beliefloop/pull/80), both databases, the loss of the database and a clean stop included. The proxy of the test environment needed its certificate in the build |
| A paid call from inside the container | An uploaded document over HTTP, then `GET /api/judgments` | `passed` on `edcf247`: admitted with two Beliefs after 12 s and investigated. The container needs the proxy settings and the certificate of the host here |
| Bootstrap, inspect, learn, maintain | `bun run demo:walk` | `passed` in run 5 on the final product code: 37 passed, 0 failed, 2 not observed (a priority finding, which came later, and a Topic with enough findings). Before: run 4 passed on `a17d288`, run 1 failed on `41eb898`, run 2 was aborted by the provider, run 3 passed on `372d87d` ([runs](../backend/evals/demo/README.md#runs-with-real-models)) |
| The same records after a restart | `bun run demo:walk --verify dist/demo-walk.json` | `passed`, 7 of 7 |
| Reset that touches the demo only | `bun run demo:reset`, `bun test tests/unit/demo.test.ts` | `passed`: 8 unit tests, and used between the runs |
| Replay without a model | `bun run demo:replay` | `passed` without a key: 7 of 7, and every filter of the activity serves records. On `edcf247` the activity **failed** for every filter, because the capture left out what Dream checked. The recording is new and holds these checks |
| Lag, competing writes, repeated delivery, interrupted publication | `bun run test:integration` | `passed`: 713 tests in 48 files, run in two parts |
| Duplicate and missed questions, false suppressions | [Comparison](../backend/evals/duplicates/README.md) | `passed` as a measurement. One run on the final product code: 22 questions, 8 Tickets, no finding wrongly suppressed. **5 of the 8 Tickets repeat an earlier one**, before the last repair 18 of 27 |
| 10 to 20 real pull requests | [Real corpus](../backend/evals/corpus/README.md) | `partial`: ten admitted, two of three chosen ones investigated, nothing reviewed. Paused by the owner's budget |

## Readiness of the interface

| Part | State |
|---|---|
| Backend | The modules run together. Tests cover the rules, and the rows above say what real models showed |
| HTTP API | Every operation is served by real modules and called over HTTP in `tests/integration` |
| Harness, `/harness` | `bun run test:web` passed with two viewers on fixtures, on the replay and on three live servers, the last one with the final product code. It is a tool and no product interface |
| Product screens | **None.** `web/src/features` is empty, `/` shows only the name, and nothing outside the harness uses the API |

## Usage and duration

Recorded per run, by model. A call that reported no tokens is counted as unknown and never as zero.

| Run | Build | Duration | Calls | Known tokens | Calls with unknown tokens |
|---|---|---|---|---|---|
| Demo run 1, failed | `41eb898` | 15 min | 191 | 1,328,635 | 2 |
| Demo run 2, aborted | `84881f1` | 2 min | 49 | 159,591 | 23 |
| Demo run 3, passed, with browser test and restart | `372d87d` | 23 min | 255 | 1,909,957 | 5 |
| Gate 3, repetition 3, complete | `2b54444`, product code of `41eb898` | 22 min | 351 | 2,735,225 | 1 |
| Gate 3, regression | `43a2045` | 34 min | 341 | 2,908,527 | 0 |
| Gate 3, new group | `43a2045` | 34 min | 503 | 4,410,078 | 3 |
| Gate 3, second new group | `a17d288` | 27 min | 330 | 2,911,380 | 4 |
| Comparison, final-1 | `41eb898` | 19 min | 165 | 1,219,627 | 0 |
| Comparison, final-2 | `41eb898` | 18 min | 144 | 1,132,310 | 3 |
| Comparison, pr80-1 | `a17d288` | 20 min | 184 | 1,513,611 | 0 |
| Comparison, pr80-2 | `a17d288` | 14 min | 142 | 1,073,878 | 0 |
| Demo run 4, passed | `a17d288` | 12 min | 163 | 1,197,602 | 1 |
| Comparison, pr80-3 | `2ad6edb` | 18 min | 127 | 1,076,982 | 1 |
| Demo run 5, passed, with browser test and restart | `2ad6edb` | 18 min | 270 | 2,390,669 | 4 |
| Corpus, intake of eleven | before integration | 9 min | 14 | 522,049 | 0 |
| Corpus, investigation, partial | `41eb898` | 20 min | 82 | 1,268,249 | 3 |

The balance of the account shows what some of them cost, in USD: demo runs 3, 4 and 5 took 0.73, 0.21 and 0.50, repetition 3 of Gate 3 0.86, its regression 0.71, the two new groups 0.81 and 0.56, and the comparisons pr80-1, 2 and 3 0.31, 0.21 and 0.23. All generation is `deepseek-flash`. Embeddings are computed locally and report no tokens.

## Product Foundation

Sign-in, members, sources, setup and status ([#84](https://github.com/GareArc/beliefloop/issues/84) to [#89](https://github.com/GareArc/beliefloop/issues/89)), with C1–C16 and both gates left as they are. **Build:** `8473659` on `feature/product-foundation`.

**What is real in this evidence.** The images, Compose, PostgreSQL, the migrations, the HTTP API, the OpenAPI document and the embedding model. **What is simulated:** Google as an OpenID provider that signs its own tokens, GitHub, and the generation model, which answers from a script. Every person and repository is invented.

| Level | State |
|---|---|
| Automated, on real PostgreSQL | 1763 unit and contract tests, 779 integration tests, `bun run check` and `smoke:compose`: `passed`. One [older timing race](https://github.com/GareArc/beliefloop/issues/69) of a recovery test showed up in the run of the whole suite. Repeated alone, it fails about once in 80 times, also on `f1b8d58`, the build before this milestone |
| Whole path on the Compose stack, with simulated Google, GitHub and model | `bun run accept:foundation`: `passed`, 29 of 29 checks on an empty volume |
| Harness | `bun run test:web`: `passed` on fixtures, on the replay and on a live server with two signed-in people |
| Sign-in at the real Google | `pending`: needs the client of the operator |
| Real GitHub and a real model through this build | `pending`: no such call was made. Earlier runs above used them before the sign-in existed |
| HTTPS behind the proxy of the operator | `pending`: tests cover the cookies and addresses that an `https` address leads to |

| Point | Shown by | Status |
|---|---|---|
| 1 Clean start with Compose | Acceptance 1, `smoke:compose` | `passed` |
| 2 Refusal without a session, reads and `X-Member-Id` included | Acceptance 2, `tests/contract/permissions.test.ts` for every operation | `passed` |
| 3 Refusal of another domain | Acceptance 3, `tests/unit/sign-in.test.ts` | `passed`, simulated Google |
| 4–6 A valid person, registration, the same account again | Acceptance 4 to 6, `tests/integration/sign-in.test.ts` | `passed`, simulated Google |
| 7 The configured first Admin | Acceptance 7, `tests/integration/members.test.ts` | `passed` |
| 8–10 Directory, own profile, a Member refused | Acceptance 8 to 10 | `passed` |
| 11 Setup of the workspace and the welcome of a person | Acceptance 11a and 11b, `tests/integration/setup-api.test.ts` | `passed` |
| 12–15 Document, repositories, backfill without repetition, visible state | Acceptance 12 to 15, `tests/integration/intake-api.test.ts`, `status-api.test.ts` | `passed`, simulated GitHub and model |
| 16–19 Finding, comments, resolution by a Member, one snapshot and its reuse | Acceptance 16 to 19, `tests/integration/finding-loop.test.ts` | `passed`, simulated model. It shows the path and nothing about judgment |
| 20 Restart | Acceptance 20 | `passed` |
| 21 Signing out and disabling | Acceptance 21 | `passed` |
| 24–25 Wrong sign-in settings with a valid model key: no request to GitHub or a model, and the queue is worked off once after the correction | Acceptance 24 and 25, `tests/integration/paused-work.test.ts` | `passed`, simulated GitHub and model |
| 26 Another domain with the same database and secret, the first Admin of it, and going back | Acceptance 26a and 26b, `tests/integration/sign-in.test.ts`, `members.test.ts` | `passed`, simulated Google |
| 27 The documented recovery of a lost Admin | Acceptance 27 runs the statement of the guide | `passed` |
| 28 One failed pull request of a hundred: `degraded`, retry and recovery | `tests/integration/status-api.test.ts`, `tests/unit/intake-state.test.ts` | `passed`, simulated GitHub and model |
| 23 Requests and responses against the OpenAPI document | Acceptance 23, `tests/contract` | `passed` |
