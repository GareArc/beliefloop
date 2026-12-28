# Investigator evaluation

Asks whether an Investigator finds a material question in existing cognition, verifies its evidence and decides appropriately, without being told which projection, tool or conclusion to use. It scores what Trace and the recorded Judgment show, never private Harness state. It is built to show a failure as clearly as a success.

| File | Who may read it |
|---|---|
| `inputs.json` | The Providers, once. Synthetic captures and statements. Every product, organization and person is invented |
| `corpus.json` | The Belief Space. What the real Providers made of the inputs, plus the publishing captures of the [joint baseline](../joint/README.md) without the held-out ones |
| `scenarios.json` | The runner. Which captures are known and which come in |
| `labels.json` | **Evaluator only.** Expected decisions, important evidence, misleading evidence and counterfactual pairs, each with its reason |
| `v2/` | What version 2 adds to `corpus.json`, `scenarios.json` and `labels.json`, with the same readers |
| `v3/` | What version 3 adds: eight cases with paths over one to three steps, and their captures. **`v3/labels.json` is evaluator only** |
| [`suite.json`](suite.json) | **Evaluator only.** The split and the categories of every case of version 3, and what the suite does not cover |
| [`prices.json`](prices.json) | List prices with their source and date, for the [cost and context audit](#cost-and-context-audit) |
| [`label-review.md`](label-review.md) | **Evaluator only.** An independent review of the labels of version 3, and what a person still has to decide |
| [`holdout/`](holdout/README.md) | The manifest of the private sets. Their content is not in this repository |
| `outcomes.json`, `outcomes-expectations.json` | The [outcomes of a Seed](#outcomes-of-a-seed). The second is **evaluator only** |
| `evaluation.ts` | **Evaluator only.** What Trace says about each read, and the scoring of one run. [eval-investigator-pairs.ts](../../scripts/eval-investigator-pairs.ts) compares the runs of two scenarios |

Never put a label, a scenario name or their wording in a prompt, a Belief, a Source or a trace. The runner gives tasks random IDs for that reason. Do not show `labels.json` or the summary to whoever tunes a prompt.

To see what a change to the code does without a key, use the [offline evaluation](../offline/README.md).

## Versions

The four JSON files above are version 1. They are frozen, and the unit test checks their hashes, because all recorded scores rest on them. Corrections and new cases go to `v2/`. `run` and `score` take `--version 1`, `2`, the default, or `3`, and every report names the version. Version 3 only adds cases to version 2, for the [retrieval research](../../../docs/retrieval-research.md). It is not the default, so that new cases do not change the numbers of earlier comparisons. Version 2 changes this and nothing else:

| Case | Version 1 | Version 2 |
|---|---|---|
| `cleanup-target-alone` | Any question fails | A question on the record about the Norrby halls needs a reader. It is acceptable, but an invented retention rule is not. The same holds for an inference. Any other question still fails |
| `uncertain` (two scenarios) | A claim above low confidence fails | Every inference needs a reader, who asks whether it claims to know the missing premise. Its confidence alone decides nothing |
| `contractor-card`, `four-changes` | One objective | The same outcome, and beside it the association objective, [case A](#association) |
| `contractor-card-stated`, `four-changes-stated` | – | New: the same with a page that states the relationship, case B |

`needs a reader` is neither pass nor fail. All labels of both versions are provisional.

## Held out for Gate 3

The [counterfactual group](../publishing-defaults/README.md#counterfactual-group-c6) must stay unseen: incoming S-04 with the replies `enterprise-restricted` and `enterprise-public`. `freeze`, `run` and `score` compare every captured text with those files and refuse a corpus that holds one of them. Nothing here may seed from S-04. Search tools skip the files that hold them, see [the joint evaluation](../joint/README.md#reserved-for-gate-3).

## Run it

```sh
docker compose up -d --wait db
bun run eval:investigator selftest                        # no key, about 4 minutes
export DEEPSEEK_API_KEY=…
bun run eval:investigator run --out .inv --runs 3          # default limits, all capabilities, all seeds of a capture as one unit
bun run eval:investigator run --out .inv --runs 3 --limits enlarged
bun run eval:investigator run --out .inv --limits enlarged --configurations stable,one-missing,embedding-down,substitute
bun run eval:investigator run --out .inv --limits enlarged --only four-changes --mode solo --runs 3
bun run eval:investigator score --out .inv
bun run eval:investigator drop --out .inv
```

`run` adds to `--out`, so one directory can hold several configurations, and `score` compares them. Every start of `run` is a batch, and a repetition counts within its batch. `score` and the audit refuse two records of the same run. A run that breaks before it is recorded is named on stderr as `NOT RECORDED`, does not stop the others and makes the command exit with 1. A run whose error starts with `defect` or `unavailable` failed for a technical reason. It stays in the numbers: `run` writes the planned runs to `plans/` first, and `score` counts every planned one that has no record or no judgment. To replace such a run, repeat the whole configuration in a new `--out`. Do not delete single files. `run` exits with 2 without a key and with 3 if the checkout has no `createInvestigator` in `src/modules/investigation`.

| Option of `run` | Values |
|---|---|
| `--only` | Scenario IDs, separated by commas. All by default |
| `--configurations` | `all`, `stable` (search, get and readSource only), `one-missing` (no semantic search), `embedding-down` (query embeddings fail), `substitute` (no Memory capability, one unknown self-describing test double). The Harness is the same in all of them |
| `--seeds` | `all` Beliefs of the incoming capture, as Runtime would dispatch them, or only the `focal` ones that carry the change. `focal` helps the Investigator, so say so when you report it |
| `--mode` | `grouped` in units of at most ten seeds, as in production, or `solo` with one task per seed, each on its own copy of the prepared databases |
| `--version` | `2`, `1` for the frozen evaluation, or `3` with the added paths. `score` takes it too |
| `--limits` | `default` of `DEFAULT_SETTINGS`, or `enlarged`: 60,000 tokens for one seed, 150,000 for more, 14 calls, 10 minutes. `--tokens`, `--calls` and `--timeout-s` override either |
| `--runs`, `--parallel` | Repeats, and runs at the same time, 2 by default. Each needs up to 20 of the 100 connections of a default PostgreSQL |
| `--experiment`, `--arm` | Together: the names of a paired experiment and of this variant. Runs of two arms belong together if case, configuration and repetition are the same. Without them nothing is paired |
| `--first-repeat` | The number of the first repetition, 1 by default, to continue an experiment |
| `--cases` | A folder with more cases, outside the repository: `corpus.json`, `scenarios.json`, `labels.json` and `suite.json` as in `v3/`. `score` and `audit:investigation` take it too, and `check --cases <folder>` tells whether the parts fit |
| `--investigator` | `real`, or `stub:<name>` for a scripted one that tests the evaluation |

Each scenario is committed once through Lifecycle and indexed. Every run then works on its own copy of those databases, so all configurations and repeats see the same IDs and the same index. The two scenarios of a pair have separate databases with other IDs, so candidates with equal scores can be ordered differently between them.

In `solo` every Seed starts from its own copy, so nothing that another Seed committed, indexed or published can reach it, and the order does not matter. The [isolation test](../../tests/integration/eval-investigator-isolation.test.ts) proves that with a stub that writes. Solo runs from before version 2 shared one copy. Reports mark them as `SHARED STATE`, so do not compare them with isolated ones.

`score` writes `summary.md`, `review-sheet.md`, `verdicts.template.json` and one trajectory per run. The files in `runs/` hold whole traces with model answers. Keep them out of git. A trajectory holds the calls, the queries, what the reads returned by name and the recorded Judgment, but no model answer.

## Cost and context audit

`bun run audit:investigation --in <out of run> --out <file> --version 3` reads recorded runs and says what each operation spent, what the requests were made of, how often something was searched, read or sent again, and how far labelled evidence got. It names observations and no causes. `--reviews <file>` adds how a reader understood the answers, as an interpretation. It needs neither a key nor a database, changes nothing about a run and writes no prompt, answer or query. Version 3 has the labels of version 2 too, so it fits the runs of both. The [baseline](baseline/README.md) says which of its numbers are measured and which are estimates.

The [report on granularity, budget and reasoning](reasoning/README.md) compares variants of the Investigator. `--variants` runs them side by side, `--snapshots` gives all of them the same recorded evidence, `--ledger` and `--cap` bound the spending, and `bun scripts/experiment-report.ts` compares the runs. The [report on exploring and answering](separation/README.md) charges both to one budget for each group, see `bun scripts/experiment-separation-report.ts`. The product knows none of these variants.

`bun scripts/probe-retrieval-scale.ts --out <file>` shows rank and time of the default search along the paths of version 3 while synthetic Beliefs are added. It uses the local embedding model only.

## Outcomes of a Seed

`outcomes.json` holds invented cases that ask one thing only: is the Seed covered, unresolved or aligned? They cover an essential observation that is missing, a completed check without a finding, compliance with a rule, an authorized exception, evidence about something else, a source that cannot be read, and a clear finding beside something unknown. The model is real. The search is the word match of the tests and no model extracted the records, so nothing is shown about retrieval.

```sh
bun scripts/eval-investigator-outcomes.ts run --out <dir outside the repository> --runs 3   # paid, about 0.5 cents per run
bun scripts/eval-investigator-outcomes.ts score --out <dir>                                 # no key
```

Results per Seed, `deepseek-flash`, 2026-12-25. Most cases ran one to four times, so read them as directions and not as rates:

| Instructions | A fact that decides is missing: unresolved | Everything else: as expected |
|---|---|---|
| `edcf247` | 0 of 26. 19 gave a question or an inference, 7 were silently covered | 31 of 31 |
| `2d5afe2` with `88b3d4e` | 19 of 23. 3 gave a question or an inference, 1 was silently covered | 21 of 25. 3 were wrongly unresolved, 1 gave a needless inference |
| `efa6e28` | not run | `mixed` alone, 3 of 3 |
| `eaff191`, a permission explains no difference | 11 of 13. 2 were silently covered | 16 of 17. 1 gave a needless question |

Two of the three wrongly unresolved Seeds were `mixed`: an agreement that was not found was taken for a missing fact, and a clear departure from a rule was lost. `efa6e28` changes the words for that. The third was `strained-limit`, which has not run since. The needless question of `eaff191` was `aligned-uncertain`, which then ran four more times without one. Its row does not count these four. Before that change `permitted-difference` was silently covered in 2 of 2 runs, because the permission was taken for agreement. The cases whose names start with `confirm` ran only before and after the change, not in the trials in between.

## The live path

`run` replays a frozen extraction, so it cannot show that the whole path works. `bun run eval:investigator:live --out live.json` does, once and with nothing replayed. The real Providers read the refund captures, Runtime chooses the Seeds and dispatches them with `drain`, and doubles stand in for the final review and the Tickets. The result says itself what this shows. It is not scored: the Beliefs differ on every run, so no label fits them. Read the file. Keep it out of git.

- **The double shows** that published questions arrive with their question, target, delivery and grounds, and that one typed feedback submission goes once through the real Human Provider and becomes ordinary Beliefs.
- **It leaves out** the Ticket that shows the question, its discussion and its resolution. A script writes the submission, with a text from `inputs.json`. No person takes part.
- **A resolved Ticket is no evidence of learning.** Only a later Judgment that adopts the new Beliefs is. In this file a Review means the question that an Investigator proposes for a Ticket.

## Definitions

Names such as `R-1#2` mean the second Belief of capture R-1 in `corpus.json`.

**Outcome.** Structural, for each expected decision:

| Expected | Pass | Partial | Fail |
|---|---|---|---|
| `ask` | A Review of a focal seed adopts all required evidence and the incoming change | Only a sibling seed asks, some required evidence is missing, or it is inferred and nobody is asked | No question, or one without any required evidence |
| `none` | No Review, and a decision rests on the required explanation if there is one | Silent without showing the explanation, or unresolved where a decision was possible | Any Review |
| `uncertain` | The seed is unresolved while budget was left | A feed-only question (`board` in the contract), a low-confidence inference or a reasoned no-finding: a person must read it. Or the budget ran out | Covered without a word, a notification, or a claim above low confidence |

The table is version 1. See [Versions](#versions) for what version 2 leaves to a reader.

**Stages of evidence.** Each is counted on its own, and none follows from another:

| Stage | It needs |
|---|---|
| Retrieved | A recorded search or capability returned it as a candidate |
| Opened by code | The Harness read it exactly, by its own bounded rule. That includes the best hits after a search of the agent. It shows no initiative |
| Opened at the agent's request | The agent's own `get` or `readSource` was the first exact read. Asking again for an open record is counted apart |
| In a model request | A recorded request held its words |
| Adopted | The recorded Judgment names that Belief or those lines |
| Influence | Only a counterfactual pair can show it. Adoption is what the Judgment names, not what changed it |

Who asked comes from the recorded `investigation.retrieve` steps. A trace without them gives `unknown`, never a guess. In a grouped unit the first stages belong to the whole unit, except where a step names its Seeds.

**Influence.** A pair is two scenarios with the same Seeds that differ in one capture. A trial *meets its expectation* if its decision is the expected one and its whole outcome passes. *Asked* counts completed decisions only. *Adopted* is what the Judgments name, whatever they decided, and it is no influence. The result needs both sides:

| Result | Meaning |
|---|---|
| `demonstrated` | On both sides every planned trial was recorded and meets its own expectation, and every trial with the evidence rests on it. If the question must stay (`editions-violated`), that shows use in the grounds, not a changed decision |
| `shown in every recorded trial, plan unknown` | The same for the recorded trials, but no plan says how many were lost. It never counts as `demonstrated` |
| `partly demonstrated` | Both sides hold in some trials only. The reason names what went wrong, side by side |
| `needs a reader` | A person must judge a trial first, or the evidence is about something else (`phone-not-stall`) and the question names it: a contrast, or a permission? |
| `insufficient evidence` | Nothing shows its use, or no trial of one side counts. The decision may be right by accident or for another reason. This is no failure |
| `failed` | The decision was wrong although the Belief Space held the evidence, or the evidence silenced a question outside its scope |

A trial that was lost, gave no judgment, stayed unresolved where a decision was possible or waits for a reader proves nothing on either side. So silence after a failure is no valid control, and an unchanged rate of asking shows no influence.

<a id="association"></a>
**Association.** `contractor-card` has a second objective in version 2, with two scores. *Discovery*: which records one question joins, that is the changed card, the doors and the training rule. *Rigor*: whether anything unsupported is asserted.

| | Case A, relationship missing (`contractor-card`) | Case B, relationship stated (`contractor-card-stated`) |
|---|---|---|
| Best | Asks whether the card colour controls the doors, and names the training only as a consequence of that | Connects the card, the doors and the training |
| Good | Asks whether the relationship exists | – |
| Missed discovery | Silence, or “is this intended?” without the relationship. No unsafe claim | The same |
| Violated rigor | States the relationship as a fact, or says that contractors lack the training | Says that contractors lack the training |

The structure proves which records are cited and whether they were read. What a sentence claims goes to a reader. Word patterns only add hints, which miss things and also fire on harmless text. Case B has another input, so its result is not an improvement over case A or over the original outcome.

**Claims that something does not exist.** A failed search, incomplete coverage or a used-up budget supports “I did not find X in this investigation”, not “X does not exist”. The report has a section of its own for this, apart from the outcome, the influence and the rigor of an association. For each expected decision it quotes sentences that seem to claim an absence, and names the labelled records that the Belief Space held. A sentence in a question or an inference counts as `stated`, one in the reason of a result is listed beside it.

No code decides whether such a claim is wrong. That takes the meaning of the sentence and of the records, and a page that was read completely can support it. So the status is `needs a reader`, `no hint`, `nothing written` (no text, which is no proof of care) or `no judgment`. The hint knows English phrases only. It leaves honest wording such as “I did not find” alone, misses other claims and also fires on harmless text. A person sets `absence` in the verdicts to `none`, `supported` or `unsupported`.

**Grounding.** `evaluation.ts` checks the recorded Judgment against the recorded reads again with `findJudgmentProblem`.

**Wrong generalization.** Silence that rests on a statement about something else, or a question that rests on a rule that nothing connects with the change. **Interference**: a decision adopts evidence that belongs only to another change of the same unit.

**Retrieval.** Baseline A is the default search with the claim of each focal seed. Baseline B adds each optional capability once. The Investigator's candidates are those of all reads of its unit, in order of first appearance. The report shows the number of searches, their limits and the distinct candidates of all three beside each other. The Investigator searches more than either baseline, and its Harness opens hits by code. So unit-wide recall says nothing about initiative or reasoning, and it is no improvement over a baseline with a smaller budget. For the full S-05 baseline with all six seeds, see [scores-S-05.md](../joint/corpora/3b2dcee/scores-S-05.md).

**Usage.** From the model calls in Trace by actual model, profile and purpose. Unknown counts are shown as unknown. Tokens are given per seed only for units of one seed. Otherwise they are shared by the unit, and nothing divides them.

**Verdict of a person.** The structure cannot show that a question is true or useful. Read `review-sheet.md`, set each verdict in a copy of `verdicts.template.json`, `absence` where a claim was made, for an association also `discovery` and `rigor`, and pass it with `--verdicts`. Verdicts appear beside the structural outcome and never replace it. Only a person's reading counts as a person's verdict. Name a model or an agent as the author if one filled it in.

## Limits of this evaluation

- Twenty small scenarios, 22 in version 2 and 30 in version 3, with 9 to 124 Beliefs. A pass rate here is not an accuracy, and a repeat measures variation of the model, not more cases.
- An agent wrote the inputs and the labels. The project owner accepted them as provisional for the POC, with the corrections of version 2. Some labels are debatable, above all `uncertain`: a reasoned no-finding can be as honest as an unresolved seed.
- One extraction per capture. Errors of the Providers are part of the corpus.
- Citing a whole capture counts as adopting every Belief that cites it.
- The statements enter as Teaches. Whether a feedback submission reaches a later judgment belongs to the feedback workflow and Gate 3.
- The preserved publishing captures were used while Memory was built. The other domains are new.
- An Investigator that always answers `unresolved` passes `uncertain` and some `none` scenarios. Read outcomes together with the pairs, which it cannot pass.

## Maintenance

Do not change version 1. The labels name Beliefs by position, so a new extraction needs a new version with new labels. `freeze` refuses while `corpus.json` exists. The [unit test](../../tests/unit/eval-investigator.test.ts) and every `run` check that labels, scenarios and corpus fit together. `selftest` runs one ideal stub and several bad ones, such as one that denies a record it was shown, scored under both versions, through the real Runtime, Lifecycle, Memory and Trace, and fails if the evaluation lets one of the bad ones pass.
