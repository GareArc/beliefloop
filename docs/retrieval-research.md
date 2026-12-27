# Memory retrieval and investigation research

**Question.** Can a growing Belief Space find relevant records and paths of several steps by computation and cheap local judgments, so that a generative model is only needed where the whole situation has to be weighed?

This is the plan for phases 0 to 5 and the rules that every phase follows. Phase 0 is done: its measurements are in the [baseline report](../evals/investigator/baseline/README.md). Phases 1 to 5 are proposals. Each one needs its own approval and its own pull request.

The work is meant to disprove its own design where it can. A negative result is a result, and the simplest variant that keeps quality wins.

## Rules for every phase

**What stays as it is.** One permanent Belief with immutable content, Lifecycle as the only writer, one result per Seed, exact references, hard call caps, and loops that run without any product feature. See the [architecture](architecture.md).

| Boundary | Rule |
|---|---|
| Cognitive core | No field, state or type for retrieval, ranking, cost or an optimization in `Belief`, `Judgment`, `Ticket` or another shared contract. A trace records what a step did, and that is enough |
| Projections | Rebuildable, each with its own checkpoint and readiness. None creates, merges or retires a Belief |
| Harness | Learns at runtime what a run offers. It names no provider, index, algorithm or optional capability. [investigation-generic.test.ts](../tests/contract/investigation-generic.test.ts) checks this |
| Local judge | Jev is the first candidate behind a private port of the module that uses it. The port speaks of questions, candidates and probabilities. No vendor type leaves its adapter, and there is no general AI framework |
| Reduction | Order, defer or leave out with a record, and always with a way back. No score of a local judge removes a candidate for good |
| Evidence | A hit is a candidate. Only a canonical read is evidence. An inferred link is no recorded relation, a missing hit proves nothing, and a stale projection stays visible |
| Ending | A limit that was reached never looks like a finished investigation |

**Who does what.** Deterministic code comes first. A local judge gets a question only if a short, explicit context decides it. A short answer does not make a question local. The generative model keeps the objective, new hypotheses, the integration of evidence, ambiguity, sufficiency and the decision to stop.

**Comparisons.**

- One factor changes at a time, on the same corpus, Seeds, limits, model and code, in the same hours. Runs are paired by case.
- At least three runs per case and group. A claim about a single case needs at least ten, because the baseline shows how far runs of the same case differ.
- Report n, mean, median, minimum, maximum, standard deviation, P95 and raw counts with denominators, per category as well as in total. Report runs that broke or were cut off.
- Regression criteria are written down and committed before the holdout is opened.
- Cost per model with version, provider, price source and date, cached and uncached input apart, retries and extra calls included, and embeddings listed even though they run locally. Standard and promotional prices stay apart. An invoice and a list price are different numbers.
- Synthetic data may show time and scale. It never supports a claim about the quality of judgments.
- Every phase ends with an audit of the boundaries above, by test where a test can do it.

**Data.** [suite.json](../evals/investigator/suite.json) sorts every case into a split and categories.

| Split | Contents | Use |
|---|---|---|
| Development | 17 cases of versions 1 and 2, and the 8 path cases of version 3 | Design and tuning |
| Historical regression | The 5 cases of the diagnosis of [PR #54](https://github.com/GareArc/beliefloop/pull/54) | Only to notice a loss |
| Independent holdout | **Empty** | A final comparison, once per phase |

The holdout has to be written by somebody who does not design the variants, and it stays unread until the criteria are committed. The reserved Gate 3 captures are not part of it and stay closed. Real internal material needs its own approval, and so does sending any material to a new provider.

## Order of the phases

The brief orders the phases 1, 2, 3, 4, 5. The baseline suggests a different emphasis, and [the end of this page](#what-phase-0-changes-about-the-order) gives the reasons.

| Task | Can be evaluated on its own? | Needs |
|---|---|---|
| 1 Query construction | Yes. Its retrieval part needs no model key | Phase 0 |
| 2 Local judgments, offline | Yes, on recorded candidates | Phase 0, a Jev credential, an approval of the data that is sent |
| 3 Exploration | Group B yes. C and D need the results of phase 2 | Phases 1 and 2 |
| 4 Context assembly | Groups A and B yes, by replaying recorded evidence | Phase 0. Group D needs phase 2 only if a judge ranks |
| 5 Integration | No | All that were accepted before |

## Phase 0 · Baseline

| | |
|---|---|
| Question | What does an investigation spend, on what, and where does it lose evidence? |
| Hypothesis | Most tokens are input that is sent again, and most losses happen in retrieval |
| Outcome | Half right. 53% of the input was sent before, but it costs almost nothing. Losses split between search (a needed record was never returned in 10 of 19 misses) and judgment (13 of 19), and one miss can have both |
| Scope | Audit of the code and of recorded traces, cost per operation, failure attribution, a suite with new multi-step cases. No change of behavior |
| Boundaries | Scripts and evaluation assets only. Nothing under `src/` or `contracts/` changes |
| Controls | Frozen corpora, default limits, one commit, three runs per case |
| Groups | The implemented Investigator |
| Metrics | Calls, tokens and list cost per operation, composition of requests, repetition, evidence at each stage, outcome per expectation |
| Acceptance | Behavior is documented, measured and estimated numbers are told apart, every number can be computed again from recorded runs, contracts and behavior are unchanged |
| Dependencies | A generative model key |
| Risks | Few runs per case. A provider that changes the model behind an alias |
| Deliverables | [Report](../evals/investigator/baseline/README.md), [audit script](../scripts/audit-investigation.ts), [suite](../evals/investigator/suite.json), this plan |

## Phase 1 · Query construction by code

| | |
|---|---|
| Question | Can queries built from the fields of a Seed replace the generative planning call? |
| Hypothesis | Short queries per field and per named thing reach what the plan reaches, because long queries push a bridging record down the list. The plan's open questions may matter more than its queries |
| Scope | The first searches of each Seed: its subject, aspect, claim and scope alone and combined, names and rare terms in them, and queries built from records that were opened. How results are merged and how near-duplicates are removed |
| Boundaries | A pure function inside the investigation module, from the records of a Seed to queries with a stated origin. It names no projection and no channel. The origin goes into the existing `investigation.retrieve` step |
| Controls | Same number of searches and of opened records in every group. Same model, limits and round budget |
| Groups | **A** as implemented. **B** queries by code, no planning call. **C** queries by code, with a planning call only if a stated and recorded condition holds, such as no new candidate. **D** the planning call plus the better queries. Each with and without scope, because scope can hide what lies in another scope |
| Metrics | Recall of labelled evidence and of intermediates at 5, 10 and 20, separately within and across scopes. Unique candidates per search, near-duplicates, cost, latency, and outcome per expectation |
| Acceptance | B or C is not worse than A in the labelled evidence returned and in outcomes, in no category, by criteria fixed before the runs. One generative call less per unit. The origin of each query is in the trace |
| Dependencies | Phase 0. Recall can be measured without a key |
| Risks | The new cases were written by the team that tunes. Queries can fit their wording. Removing the plan also removes its open questions, so B needs a variant that keeps a fixed list of questions |
| Deliverables | Builder with unit tests, recall comparison without a model, paired live comparison, decision |

## Phase 2 · Local judgments with Jev

| | |
|---|---|
| Question | Which judgments about a candidate can a cheap typed model make as well as a reference, and from how little context? |
| Hypothesis | Relevance and exceptions between two short records are local. The value of an intermediate and what to do next are not, or only with the goal and the path so far |
| Scope | Seven tasks, offline on recorded candidates: relevance, value as a connection, novelty, priority, exception or conflict, next action, redundancy in the context. Nothing in a live run changes before a task passed |
| Boundaries | One private port and one adapter outside the cognitive core. No vendor type in `contracts/`. The model version is pinned. Without a key, or during an outage, the order of the search stands |
| Controls | Same pairs for every judge. Labels written before any judge runs and by two readers for a sample. Thresholds are chosen on the development split only. The order of options is varied, because the documentation says that a choice leans to the first |
| Groups | Heuristics (word overlap, shared source), the search score, a local reranker, Jev, a generative reference, human labels. For the context: **A** the two claims, **B** plus subject and aspect, **C** plus scope, **D** plus the question, **E** plus the path so far |
| Metrics | Precision and recall at the budget that is used, average precision, calibration, agreement between readers, cost and latency per candidate, share of labelled evidence that a ranking would push out of the context |
| Acceptance | Per task: Jev beats the best free method on the development split by a margin fixed in advance, and loses no labelled exception or intermediate within the budget. Otherwise the task keeps the free method. Shadow runs follow before any live use |
| Dependencies | A Jev credential and an approval of the material that is sent. Phase 0. Labels |
| Risks | The published results contain no relevance task and show weak results on sequential tasks. Input at the standard price of $0.042 per million tokens is cheaper than uncached input of the current model, and 14 times as expensive as its cached input off-peak, so extra calls can cost more than they save. The provider's retention terms are not known yet |
| Deliverables | Labelled pairs, comparison per task and context, a decision per task, adapter only if a task passes |

## Phase 3 · Bounded exploration over several steps

| | |
|---|---|
| Question | Can code follow a path through intermediates without a generative call for each step? |
| Hypothesis | A second search from the subject of an opened record reaches most next steps. Which intermediate deserves it is the hard part |
| Scope | Expansion from opened records with a limit per Seed, detection of repetition, and an ending that says why it stopped |
| Boundaries | Uses `search`, `get` and whatever a run offers by description. No projection is addressed by name. A link that expansion infers is a reason to read, never a relation |
| Controls | Same searches, opened records and tokens in every group. Same final prompt |
| Groups | **A** as implemented. **B** expansion by code. **C** B with the priority of the judge that passed phase 2. **D** C with a generative step when expansion stalls |
| Metrics | Recall of intermediates and of ends by number of steps, wasted reads, searches per found path, generative calls, outcome per expectation, false connections on the consistent variants |
| Acceptance | More complete paths than A at the same budget, no more false connections, and a limit that is still recorded as a limit |
| Dependencies | Phase 1 for the queries, phase 2 for C and D |
| Risks | Expansion fills the context with related but useless records. The corpus is small, so nearly everything is reachable. Larger collections are needed for this phase |
| Deliverables | Expansion policy with tests, comparison by number of steps, cases with larger collections |

## Phase 4 · Context assembly by code

| | |
|---|---|
| Question | What does the final reasoning need to see, and in which form? |
| Hypothesis | Repetition and administrative fields can go without loss. The gain in money is small as long as the provider bills cached input at a fiftieth, but the gain in rounds is not, because every input token counts toward the limit |
| Scope | Fields of a record in the prompt, order, one appearance per record, full text on request, the way tools are described |
| Boundaries | Changes how evidence is shown, not what counts as evidence. What was left out is recorded and can be opened. Each Seed keeps its coverage |
| Controls | The same recorded evidence, replayed into each form. The model and the instructions stay the same |
| Groups | **A** as implemented. **B** duplicates removed and compact records. **C** short form first, full record on request. **D** selection within a budget, with everything that was left out named and available |
| Metrics | Input tokens, cached share, output and reasoning tokens, rounds until the limit, evidence adopted, outcome per expectation |
| Acceptance | Fewer tokens per unit and no loss in any category. A form that breaks the provider's cache has to win by cost, not by tokens |
| Dependencies | Phase 0. Independent of phases 1 to 3 |
| Risks | A changed prefix loses the cache. A missing scope hides an exception |
| Deliverables | Renderer variants with tests, replay comparison, live confirmation |

## Phase 5 · Integration

| | |
|---|---|
| Question | Do the accepted parts keep their effect together? |
| Hypothesis | The effects overlap, so the sum is smaller than the parts |
| Scope | Only parts that passed their own phase |
| Boundaries | A full audit of the boundaries of all phases |
| Controls | Same suite, limits, model and hours. The holdout is opened once |
| Groups | **A** baseline, then cumulatively **B** queries, **C** local judgments, **D** exploration, **E** context, **F** everything with the generative fallback. Then each part removed from F |
| Metrics | All of the above, and the share of simple cases that need one generative call |
| Acceptance | Quality preserved in every category by the committed criteria. The targets below are aims, not thresholds |
| Dependencies | Every accepted phase, a holdout |
| Risks | Overlapping savings, a holdout that is too small to show a loss |
| Deliverables | Integrated comparison, ablations, recommendation of what to keep and what to drop |

Aims: half the generative calls, 60% less input, half the output, 40% less cost, one generative call for simple cases, the same quality and no retrieval field in the core.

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

## What Phase 0 changes about the order

The numbers are from the [baseline](../evals/investigator/baseline/README.md), mostly from 66 runs of 22 cases with the default limits. Shares are of the list cost.

1. **The money goes into reasoning, not into input.** Reasoning tokens are 73% of the cost and all input together is 14%. Sending 60% less input would save at most 8%, unless it also shortens the reasoning, which nobody has measured. Removing the planning call saves at most 10%. So the aim of 40% less cost cannot be reached by phases 1 and 4 alone.
2. **Grouping seems to hide chains.** The same Seed named a whole chain in 7 of 8 runs alone and in 2 of 6 runs in a group of four or six. One task per Seed used 3.3 times the tokens and cost 1.3 times as much. This is a hypothesis from two old cases and few runs. A Seed alone also has the whole token limit for itself, so the step below has to separate grouping from the limit.
3. **Final answers are lost to their own length.** Three of 66 were cut off after 20,000 tokens and more of reasoning. Two of these units had nothing left for a repair, so every Seed stayed unresolved.
4. **The token limit counts a cached token like any other.** 28 of 66 units reached it, and 47% of what they had used was cached input, which costs a fiftieth. A smaller context therefore buys rounds and not money.
5. **The plan earns its call, and so do the rounds for chains.** The plan was the first to return 66 of 174 pieces of labelled evidence, the first search 69. The model's own rounds add almost nothing to direct questions, but found most of the later steps of chains. Code has to match both before either can go.
6. **Small collections flatter the search.** Among 5,000 synthetic Beliefs every path case still has one record in the first ten hits, but the next step of its chain falls from rank 11 or 12 to 36 and lower, or out of the first 50.

**Proposed order.**

| Step | What | Why here |
|---|---|---|
| New, first | **Limits and grouping.** Seeds per unit or per final answer, counting tokens by cost, a bound for the reasoning of the final answer | The clearest losses and the largest costs. No new provider and no new retrieval. It changes what a limit means, so it needs its own approval |
| 1 with 3B | **Queries and one step of expansion by code, as one retrieval experiment** | Chains break between one record and the next, and better first queries alone do not repair that. Both can be measured by recall without a model |
| 4 | **Context assembly** | Independent. Its aim should be rounds within the limit and a shorter final answer, not input tokens |
| 2 | **Local judgments** | In these small collections nearly everything that was returned was also shown, so there is nothing to rank yet. Larger collections have to come first |
| 3C, 3D | **Exploration with a judge and a fallback** | Needs all of the above |
| 5 | **Integration** | As in the brief |

If the first step is not wanted, phase 1 can start at once. Its retrieval part depends on nothing else.
