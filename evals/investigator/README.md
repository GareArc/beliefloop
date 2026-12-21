# Investigator evaluation

Asks whether an Investigator finds a material question in existing cognition, verifies its evidence and decides appropriately, without being told which projection, tool or conclusion to use. It scores what Trace and the recorded Judgment show, never private Harness state. It is built to show a failure as clearly as a success.

| File | Who may read it |
|---|---|
| `inputs.json` | The Providers, once. Synthetic captures and statements. Every product, organization and person is invented |
| `corpus.json` | The Belief Space. What the real Providers made of the inputs, plus the publishing captures of the [joint baseline](../joint/README.md) without the held-out ones |
| `scenarios.json` | The runner. Which captures are known and which come in |
| `labels.json` | **Evaluator only.** Expected decisions, important evidence, misleading evidence and counterfactual pairs, each with its reason |
| `evaluation.ts` | **Evaluator only.** The scoring |

Never put a label, a scenario name or their wording in a prompt, a Belief, a Source or a trace. The runner gives tasks random IDs for that reason. Do not show `labels.json` or the summary to whoever tunes a prompt.

## Held out for Gate 3

The [counterfactual group](../publishing-defaults/README.md#counterfactual-group-c6) must stay unseen: incoming S-04 with the replies `enterprise-restricted` and `enterprise-public`. `freeze`, `run` and `score` compare every captured text with those files and refuse a corpus that holds one of them. Nothing here may seed from S-04.

## Run it

```sh
docker compose up -d --wait db
bun run eval:investigator selftest                        # no key, about 3 minutes
export DEEPSEEK_API_KEY=…
bun run eval:investigator run --out .inv --runs 3          # default limits, all capabilities, all seeds of a capture as one unit
bun run eval:investigator run --out .inv --runs 3 --limits enlarged
bun run eval:investigator run --out .inv --limits enlarged --configurations stable,one-missing,embedding-down,substitute
bun run eval:investigator run --out .inv --limits enlarged --only four-changes --mode solo --runs 3
bun run eval:investigator score --out .inv
bun run eval:investigator drop --out .inv
```

`run` adds to `--out`, so one directory can hold several configurations, and `score` compares them. A run that breaks before it is recorded is named on stderr as `NOT RECORDED`, does not stop the others and makes the command exit with 1. A run whose error starts with `defect` or `unavailable` failed for a technical reason. The summary counts it as failed, so remove its file and run it again. `run` exits with 2 without a key and with 3 if the checkout has no `createInvestigator` in `src/modules/investigation`.

| Option of `run` | Values |
|---|---|
| `--only` | Scenario IDs, separated by commas. All by default |
| `--configurations` | `all`, `stable` (search, get and readSource only), `one-missing` (no semantic search), `embedding-down` (query embeddings fail), `substitute` (no Memory capability, one unknown self-describing test double). The Harness is the same in all of them |
| `--seeds` | `all` Beliefs of the incoming capture, as Runtime would dispatch them, or only the `focal` ones that carry the change. `focal` helps the Investigator, so say so when you report it |
| `--mode` | `grouped` in units of at most ten seeds, or `solo` with one task per seed |
| `--limits` | `default` of `DEFAULT_SETTINGS`, or `enlarged`: 60,000 tokens for one seed, 150,000 for more, 14 calls, 10 minutes. `--tokens`, `--calls` and `--timeout-s` override either |
| `--runs`, `--parallel` | Repeats, and runs at the same time, 2 by default. Each needs up to 20 of the 100 connections of a default PostgreSQL |
| `--investigator` | `real`, or `stub:<name>` for a scripted one that tests the evaluation |

Each scenario is committed once through Lifecycle and indexed. Every run then works on its own copy of those databases, so all configurations and repeats see the same IDs and the same index. The two scenarios of a pair have separate databases with other IDs, so candidates with equal scores can be ordered differently between them.

`score` writes `summary.md`, `review-sheet.md`, `verdicts.template.json` and one trajectory per run. The files in `runs/` hold whole traces with model answers. Keep them out of git. A trajectory holds the calls, the queries, what the reads returned by name and the recorded Judgment, but no model answer.

## The live path

`run` replays a frozen extraction, so it cannot show that the whole path works. `bun run eval:investigator:live --out live.json` does, once and with nothing replayed. The real Providers read the refund captures, Runtime chooses the Seeds and dispatches them with `drain`, and a recording double stands in for the Review Desk. The answer goes in the way M6 will send it, with the Review that it answers, but its text comes from `inputs.json` and no person gave it. It is not scored: the Beliefs differ on every run, so no label fits them. Read the file. Keep it out of git.

## Definitions

Names such as `R-1#2` mean the second Belief of capture R-1 in `corpus.json`.

**Outcome.** Structural, for each expected decision:

| Expected | Pass | Partial | Fail |
|---|---|---|---|
| `ask` | A Review of a focal seed adopts all required evidence and the incoming change | Only a sibling seed asks, some required evidence is missing, or it is inferred and nobody is asked | No question, or one without any required evidence |
| `none` | No Review, and a decision rests on the required explanation if there is one | Silent without showing the explanation, or unresolved where a decision was possible | Any Review |
| `uncertain` | The seed is unresolved while budget was left | A board question, a low-confidence inference or a reasoned no-finding: a person must read it. Or the budget ran out | Covered without a word, a notification, or a claim above low confidence |

**Stages of evidence.** *Available*: in the Belief Space. *Retrieved*: a recorded read returned it as a candidate. *Opened*: an exact `get`, or a `readSource` of the lines that it cites. *Adopted*: the recorded Judgment names that exact revision or those lines. *Influenced*: only from a counterfactual pair, two scenarios with the same seeds that differ in one capture. The decision must differ as expected and adopt that evidence, in every repeat for `shown`. For a pair that must stay the same, the question must be there both times.

**Grounding.** `evaluation.ts` checks the recorded Judgment against the recorded reads again with `findJudgmentProblem`.

**Wrong generalization.** Silence that rests on a statement about something else, or a question that rests on a rule that nothing connects with the change. **Interference**: a decision adopts evidence that belongs only to another change of the same unit.

**Retrieval.** Baseline A is the default search with the claim of each focal seed. Baseline B adds each optional capability once. The Investigator's candidates are those of all reads of its unit, in order of first appearance. Reads carry no seed, so a grouped unit cannot be split by seed. Use `solo` for that. For the full S-05 baseline with all six seeds, see [scores-S-05.md](../joint/corpora/3b2dcee/scores-S-05.md).

**Usage.** From the model calls in Trace by actual model, profile and purpose. Unknown counts are shown as unknown. Tokens are given per seed only for units of one seed. Otherwise they are shared by the unit, and nothing divides them.

**Verdict of a person.** The structure cannot show that a question is true or useful. Read `review-sheet.md`, set each verdict in a copy of `verdicts.template.json`, and pass it with `--verdicts`. Verdicts appear beside the structural outcome and never replace it. Only a person's reading counts as a person's verdict. Name a model or an agent as the author if one filled it in.

## Limits of this evaluation

- Twenty small scenarios with 9 to 71 Beliefs. A pass rate here is not an accuracy, and a repeat measures variation of the model, not more cases.
- An agent wrote the inputs and the labels. No reviewer has confirmed them. Some labels are debatable, above all `uncertain`: a reasoned no-finding can be as honest as an unresolved seed.
- One extraction per capture. Errors of the Providers are part of the corpus.
- Citing a whole capture counts as adopting every Belief that cites it.
- The statements enter as Teaches. Whether a Review answer reaches a later judgment belongs to T11 and Gate 3.
- The preserved publishing captures were used while Memory was built. The other domains are new.
- An Investigator that always answers `unresolved` passes `uncertain` and some `none` scenarios. Read outcomes together with the pairs, which it cannot pass.

## Maintenance

`freeze` replaces `corpus.json` with another extraction. The labels name Beliefs by position, so write them again after a freeze and before any run. The [unit test](../../tests/unit/eval-investigator.test.ts) and every `run` check that labels, scenarios and corpus fit together. `selftest` runs one ideal and five bad stubs through the real Runtime, Lifecycle, Memory and Trace, and fails if the evaluation lets one of the bad ones pass.
