# Memory retrieval and investigation research

**Question.** Can a growing Belief Space find relevant records and paths of several steps by computation and cheap local judgments, so that a generative model is only needed where the whole situation has to be weighed?

This page holds what stays true from one experiment to the next: the rules, the method, the data and how they are kept apart. The phases, their order and their state are in [issue #130](https://github.com/GareArc/beliefloop/issues/130). Results are in dated reports beside their data, the [baseline](../backend/evals/investigator/baseline/README.md), [granularity, budget and reasoning](../backend/evals/investigator/reasoning/README.md) and [exploring, answering and one allowance for both](../backend/evals/investigator/separation/README.md).

The work is meant to disprove its own design where it can. A negative result is a result, and the simplest variant that keeps quality wins.

## Rules for every experiment

**What stays as it is.** One permanent Belief with immutable content, Lifecycle as the only writer, one result per Seed, exact references, hard call caps, and loops that run without any product feature. See the [architecture](architecture.md).

| Boundary | Rule |
|---|---|
| Cognitive core | No field, state or type for retrieval, ranking, cost or an optimization in `Belief`, `Judgment`, `Ticket` or another shared contract. A trace records what a step did, and that is enough |
| Projections | Rebuildable, each with its own checkpoint and readiness. None creates, merges or retires a Belief |
| Harness | Learns at runtime what a run offers. It names no provider, index, algorithm or optional capability. [investigation-generic.test.ts](../backend/tests/contract/investigation-generic.test.ts) checks this |
| Local judge | Jev is the first candidate behind a private port of the module that uses it. The port speaks of questions, candidates and probabilities. No vendor type leaves its adapter, and there is no general AI framework |
| Reduction | Order, defer or leave out with a record, and always with a way back. No score of a local judge removes a candidate for good |
| Evidence | A hit is a candidate. Only a canonical read is evidence. An inferred link is no recorded relation, a missing hit proves nothing, and a stale projection stays visible |
| Ending | A limit that was reached never looks like a finished investigation |

**Who does what.** Deterministic code comes first. A local judge gets a question only if a short, explicit context decides it. A short answer does not make a question local. The generative model keeps the objective, new hypotheses, the integration of evidence, ambiguity, sufficiency and the decision to stop.

**Comparisons.**

- One factor changes at a time, on the same corpus, Seeds, limits, model and code, in the same hours. Runs are paired by case.
- At least three runs per case and group. A claim about a single case needs at least ten, because the baseline shows how far runs of the same case differ.
- Report n, mean, median, minimum, maximum, standard deviation, P95 and raw counts with denominators, per category as well as in total. Report runs that broke or were cut off.
- Regression criteria are written down and committed before the runs that confirm a result.
- Cost per model with version, provider, price source and date, cached and uncached input apart, retries and extra calls included, and embeddings listed even though they run locally. Standard and promotional prices stay apart. An invoice and a list price are different numbers.
- Arms are compared only within one batch, and every batch has its own control. The model, the provider and the hour differ between batches. Before equal scores had a [stable order](architecture.md#hybrid-memory-projection), the same recorded searches could also return other records in another batch.
- Say which resources of the arms were equal: observed cost, limit of money, tokens, calls or time. "Same budget" without one of these words says nothing. An allowance that only refuses the next call is no ceiling: report how many runs went beyond it and by how much. Report results also by scenario and without the scenario that gained most.
- What a model call was for and how it ended are two facts. A failed call keeps its phase, and where the record does not show the phase, the report says so.
- A run that the harness itself stopped, by a spending cap or a full database, says nothing about its arm. Set it aside for every arm, say so, and run the cell again.
- Synthetic data may show time and scale. It never supports a claim about the quality of judgments.
- Every experiment ends with an audit of the boundaries above, by test where a test can do it.

**Identity of a run.** A repetition counts within one batch, so “run 1” of two batches are two runs. `runIdOf` in [evaluation.ts](../backend/evals/investigator/evaluation.ts) names a run by batch, configuration and place, and the audit refuses two records of the same name. Only runs that were planned as an experiment are paired: `--experiment` and `--arm` record it, and `--first-repeat` continues one. Older runs have no experiment and are never paired afterwards.

**What a failure may be called.** Three layers, never mixed:

| Layer | Says | Comes from |
|---|---|---|
| Observation | What the trace shows: never returned, returned but not opened, shown but not cited, a limit, a lost answer | Code. An intermediate step counts only if a label names it and it was visible |
| Reading | What the answer seems to mean: right with an incomplete citation, reasonable uncertainty, a connection not raised, a semantic error | A person or an agent that read it, named as such, with a reason |
| Cause | Why the model answered so | Only a comparison that changes one factor. Neither the trace nor a reader shows it |

An expectation that was not met is no proof of wrong reasoning. Raising a hypothesis, asking a fitting question and supporting a conclusion are three different results.

## Data

| Split | Contents | Who may read it | Use |
|---|---|---|---|
| Development | 17 cases of versions 1 and 2, and the 8 path cases of version 3 | Everybody | Design and tuning |
| Historical regression | The 5 cases of the diagnosis of [PR #54](https://github.com/GareArc/beliefloop/pull/54) | Everybody | Only to notice a loss |
| Validation | Written by an independent author, kept outside the repository | The evaluator | Aggregates only, to choose between variants. It wears out with every look |
| Final holdout | The same, a separate set | The evaluator | Once, after the criteria and the variants are committed |

[suite.json](../backend/evals/investigator/suite.json) sorts the public cases and names those whose label is open. An open label is reported and is no hard gate. The [label review](../backend/evals/investigator/label-review.md) says why. The reserved Gate 3 captures belong to none of these splits and stay closed. Real internal material needs its own approval, and so does sending any material to a new provider.

### Protocol of the private sets

1. **Author.** Somebody who does not design the variants writes cases, records and labels, without knowing the variants. The sets cover direct questions, paths, counterevidence, ambiguity, missing facts and several Seeds, and copy no known failure.
2. **Freeze.** Before the first run the author publishes a [manifest](../backend/evals/investigator/holdout/README.md): number of cases, categories and a hash of each file, and nothing about their content.
3. **Commit first.** Variants, criteria and number of runs are committed before a set is opened.
4. **Run.** The evaluator runs them with `--cases <folder>` and returns aggregates: outcomes by category, tokens, cost. No text, no topic, no single case.
5. **Do not iterate.** A variant that was changed after the final holdout needs a new holdout. A case that somebody explained to the designer moves to the development split.

**What this cannot guarantee.** If author, evaluator and designer are agents in one environment, only instructions and separate files keep them apart, and nothing technical prevents a look. They can also share habits of the same model. A set written by a person is stronger evidence.

## What earlier work and research say

**In this repository.** The first evaluation of the Investigator found 64 of 66 direct questions and none of 12 indirect ones ([PR #54](https://github.com/GareArc/beliefloop/pull/54)). The diagnosis found that the corpus of the indirect case never states its link. With one clarifying sentence, 7 of 8 runs with four Seeds found it and none of four runs with six Seeds, which all reached the token limit. Louvain clusters were tried as a retrieval channel and rejected. These cases are known to everybody who tuned the Investigator, so they serve as regression cases only.

**Outside.** None of the following measured paths over several steps in a store of short claims with code or cheap models. They give reasons for hypotheses and no evidence for this system.

| Source | Relevant result | Limit for us |
|---|---|---|
| [Advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use), Anthropic, November 2025 | Tool calls written as programs used 37% fewer tokens on research tasks | Internal tests. Less useful if the model has to see every intermediate result |
| [EfficientRAG](https://aclanthology.org/2024.emnlp-main.199/), EMNLP 2024 | A small trained labeler and filter replaces repeated generative calls, with recall 81.84 at 6.41 chunks on HotpotQA | On MuSiQue only 49.51, below plain retrieval of ten. Needs training data and questions about named entities |
| [LongMemEval](https://arxiv.org/abs/2410.10813), ICLR 2025 | Keys enriched with facts raise recall by 9.4%, and how the evidence is read changes accuracy by up to 10 points | Chat histories |
| [PRISM](https://arxiv.org/abs/2605.12260), preprint | A routed memory reaches 0.831 on LoCoMo with 2,023 tokens of context | Its typed paths showed no effect of their own. The gain came from a generative reranker |
| [Jev](https://docs.typesafe.ai) 1.13.0, [paper](https://arxiv.org/abs/2609.37647) | Better than a 27B model on 27 of 37 datasets | No relevance task. Weak on sequential tasks. Overconfident choices. The documentation advises against questions over several steps and against surplus context |

Prices and versions were read on 2026-12-27.
