# Does consolidating inferred memory slow growth without impairing retrieval?

**BeliefLoop research manuscript · v0.1 · exploratory single-repository study**

## Abstract

We separated two interventions in organizational memory. One adds inferences to a stream of observed changes. The other retires inferred claims judged equivalent. We replayed 678 public Dify pull requests (PRs) in merge order. After a 78-PR history, the next 600 PRs added 963 active items with inference and 840 with semantic consolidation, a 12.8% reduction in net growth. The corresponding scope prediction scores were 298 and 300 out of 543. Observations alone scored 302. The semantic strategy collapsed some distinct concerns. The experiment establishes a reduction in active records on this trace. It does not establish semantic preservation, improved product judgments or convergence.

## 1. Question and estimand

Each merge is a separate event, even when two titles coincide. We ask whether redundant interpretations can be removed while preserving access to prior evidence. An unbounded stream of distinct events can keep growing indefinitely. Our primary estimand is the reduction in active growth relative to the same inference stream without maintenance.

Let G be final active items minus initial active items. We report 1 − G(semantic) / G(write). The paired comparison holds new observations and proposed interpretations fixed. Decisions change subsequent retrieval, while proposal generation uses observations only. This isolates a direct maintenance effect. It leaves the feedback from retrieved hypotheses to future proposals unmeasured.

[A-MEM](https://arxiv.org/abs/2502.12110) studies evolving, interconnected memories. We focus on the cost of adding derived records and on preserving distinct evidence. Following the temporal leakage concern of [Ji et al.](https://arxiv.org/abs/2010.11060), the evaluator hides the entire current block from retrieval. Our source snapshots still have the historical limitations discussed below.

## 2. Data and cold start

We sampled the [Dify public repository](https://github.com/langgenius/dify/pulls?q=is%3Apr+is%3Amerged) through GitHub REST pulls, closed state, 100 rows per page, pages 5–12. We deduplicated PR numbers, required a merge before 2026-12-11 06:55:39 UTC (the previous pilot boundary), and sorted by merge timestamp then number. No PR number overlapped the previous mixed replay. All 678 retained PRs came from the API. We added no synthetic decisions, duplicate examples or simulated user feedback.

The sample runs from 2026-11-23 02:56:00 through 2026-12-11 06:10:48 UTC. These pages are a convenience sample, not an exhaustive merge log. A merge documents an event on its target branch. It does not establish deployment. We used titles and branch metadata, without diffs, comments, later release evidence or human labels. Titles could have changed after merge. The recorded sample, rather than mutable API pagination, defines the cohort.

The warm arm initializes from the first 78 observations, of which 74 have a usable label. No model generates initial beliefs from future code or a present-day repository summary. The empty arm omits these observations. Both evaluate the same remaining 600 PRs in 30 consecutive blocks of 20, then ten empty ticks. Duration is measured in arrivals, not days. A tick with no incoming work does not initiate inference.

## 3. Methods

### Prequential retrieval task

For each incoming PR we mask its conventional title prefix. The target is the complete lowercase scope inside parentheses, including any joint scope. We score 543 explicit labels across 50 distinct strings. All 600 PRs enter memory after evaluation. The remaining 57 lack labels and cannot vote or supply labelled premises. A frequent-scope reference that always answers web matches 252/543, reported descriptively using the evaluation distribution.

We embed the masked title with Xenova multilingual-e5-small, quantized ONNX, query prefix for all items, normalized mean pooling. For each labelled query we rank visible labelled observations and inferred topic strings by cosine similarity, breaking ties by recorded index. The three nearest vote by plurality with nearest-first tie breaking. No result counts as a miss. Coverage@5 asks whether any of the first five has the target scope. This is a metadata routing proxy. It measures neither contradiction discovery nor a human decision to raise a Review.

### Writeback and maintenance

1. Score all incoming queries against the preceding snapshot, then admit the batch. The observation identity is the PR number.
2. After labels become visible, pair each scoped arrival with its nearest earlier observation from a prior block with identical branch and scope, if one exists. DeepSeek Flash sees only two masked titles and proposes a specific recurring concern supported by both, or abstains. Each accepted phrase becomes a tentative Inferred item with two immutable premise IDs. In the warm run 430 eligible pairs produced 363 phrases. The empty run produced 336 from 408.
3. For each new inference, compare up to three nearest earlier proposals in the same branch and scope, including earlier arrivals in the block. DeepSeek Flash votes on interchangeability. Only a positive match to a still-active item may retire the newer inference. Retain its identity and premises in ancestry. Retired candidates are skipped without backfill. A repeated inference never counts as independent corroboration.
4. Carry the active snapshot forward. A control keeps observations alone. A second keeps every inference. A third, added after inspection as a diagnostic, collapses only identical topic strings in the same branch and scope across the active set. The semantic arm tests the Dream Deduplicator alone. No Curator, Synthesizer, automatic time expiry or external feedback was exercised.

Model proposals and pair votes were cached across compatible arms. Generation used the deepseek-flash alias, thinking off, JSON mode, maximum 1,800 output tokens per request, up to ten proposal pairs or sixteen comparison pairs per call. Shape and count failures were eligible for up to three attempts in total. Positional alignment can still fail silently. This is an offline simulator. It precomputes similarity matrices and masks future candidates before ranking. No online latency or scalability claim follows.

## 4. Results

| Initial history | Policy | Final active | Net growth | Retired | Correct / 543 | Covered / 543 |
|---:|---|---:|---:|---:|---:|---:|
| 78 | Observations | 678 | 600 | 0 | 302 | 380 |
| 78 | Write all | 1,041 | 963 | 0 | 298 | 376 |
| 78 | Exact, diagnostic | 1,002 | 924 | 39 | 299 | 376 |
| 78 | Semantic | 918 | 840 | 123 | 300 | 376 |
| 0 | Observations | 600 | 600 | 0 | 270 | 352 |
| 0 | Write all | 936 | 936 | 0 | 271 | 350 |
| 0 | Exact, diagnostic | 895 | 895 | 41 | 272 | 352 |
| 0 | Semantic | 823 | 823 | 113 | 271 | 351 |

| Warm active count | Start | 5 | 10 | 15 | 20 | 25 | 30 | 40 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Observations | 78 | 178 | 278 | 378 | 478 | 578 | 678 | 678 |
| Write all | 78 | 226 | 383 | 545 | 711 | 875 | 1,041 | 1,041 |
| Semantic | 78 | 214 | 351 | 493 | 633 | 779 | 918 | 918 |

**Growth.** Warm semantic consolidation retired 123/363 inferred items (33.9%). Relative to all incoming and inferred items the reduction was 123/963 (12.8%). With no initialization it was 113/936 (12.1%). In the warm arm, 678 observations and all 363 proposal identities remained historically available. No physical storage reduction was measured.

**Cold start.** On the first five blocks the warm semantic arm scored 70/98 versus 52/98 for empty. The first block alone explains 17 of the 18 additional hits because an empty store cannot vote. Across the full stream, excluding block one, the scores are 283/523 and 271/523. The history size was a design choice. We did not optimize it.

**Paired outcomes.** Warm semantic consolidation corrected three errors and introduced one relative to write-all. Empty corrected one and introduced one. A two-hit warm difference does not establish a quality improvement or non-inferiority. Observations alone had the highest warm score. Shared evolving state and one repository make an independent-trial significance test inappropriate.

**Quiet period.** All eight trajectories stayed flat. This is a check of the finite trigger policy in a synchronous replay. It cannot establish that an asynchronous deployment drains backlogs or that autonomous reasoning converges.

### Failure analysis

Only 25 of 123 warm semantic retirements matched the surviving phrase verbatim. Different wording does not prove distortion. Two post-hoc counterexamples demonstrate why ancestry alone is inadequate.

| Retired topic | Survivor | PR pairs, retired → survivor |
|---|---|---|
| plugin-dependent data refresh | workflow run history data loading | 47123 + 47069 → 47098 + 46981 |
| intent prefetching | avoiding failed record refetch | 47598 + 47104 → 47467 + 47103 |

In both cases the survivor omits a distinction visible in the retired phrase. The experiment has no independent annotation of all pairs. We cannot estimate a lossless compression rate or treat all 123 retirements as safe. The exact strategy and semantic strategy also have different candidate budgets. Their difference cannot be attributed solely to the language model.

### Usage

The combined cached experiment used 64 generation requests (23,732 tokens) and 94 comparison requests (31,697 tokens), including retries. Total 55,429 provider-reported input and output tokens. This is a shared ledger across both starts, not the price of any single policy. Local embeddings, voting and offline replay are excluded.

## 5. Limits and evidence required for stronger claims

This exploratory trace was not independently preregistered. The earlier synthetic and mixed pilots informed design and are excluded from the results. One repository, a mutable model alias, correlated PRs, unequal class frequencies and title-only inputs limit external validity. The score rewards conventional engineering scope, which may be only weakly related to business intent. Serving a historical inference as an unweighted vote can amplify its original evidence.

A stronger evaluation needs independent chronological cohorts, matched candidate budgets, repeated model runs, and reviewers blinded to strategy who label equivalence, lost conditions and downstream decision changes. Report disagreements and adjudication. An adaptive arm must let each snapshot influence future proposals. Product-level conclusions also require authentic feedback with timestamps, revision evidence and a task where the next change can invalidate a prior belief.

## 6. Reproduction

Run `python3 evals/dify-replay/replay.py` with Python 3.10+ from the repository root. Standard output contains all eight trajectories. Standard error reports the shared per-cycle token ledger and paired checks. The [replay script](replay.py) uses [frozen evidence](replay.jsonl) and requires no model key. The replay checks uniqueness, ordering, visibility, branch/scope compatibility, ancestry and idle stability.

Each JSON line begins with a tag. O records an observation index, PR number, UTC time, anonymized branch index, label and two ranked lists (warm then empty). Each list ends after five permanent observations or exhaustion, so filtering inactive hypotheses suffices for both metrics. I records an inference index, arrival and premise indices, included start offsets (0 warm, 78 empty) and proposal text. D records new and prior inference indices, offsets and a vote. U records request identifier, input, output, cached input and finish reason. Cached input is already included. PR numbers resolve under [langgenius/dify](https://github.com/langgenius/dify/pulls). Frozen replay reproduces scoring and state transitions, not independent model generation or verification of embedding ranks.
