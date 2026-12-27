# Exploring, answering and one budget for both, 27 December 2026

Phase 0.6 asked two things. Does the Investigator find more if exploring and the final answer are separate steps (hypothesis A)? Does a compact, explicit form of the answer save reasoning without a weaker contract (hypothesis B)? The rules of the [retrieval research](../../../docs/retrieval-research.md) apply. Every variant lives in `scripts/`. `src/` and `contracts/` are unchanged, and nothing here is active in the product.

## In short

1. **Nothing is confirmed, so nothing is ready to be switched on.** On unseen cases the candidate, one answer per Seed with low effort under one shared budget, passed as much or more than both controls (113 of 116 against 109 and 106). It was dearer than both, where the frozen criteria asked for cheaper.
2. **What did carry over is reliability.** With a budget that counts a cached token at its price, separate answers lost none of 430 Seeds in three batches. The Investigator as it is lost 48 of 750 under its own limits and the same money, mostly whole groups at once, because a long joint answer was cut off or timed out.
3. **More room alone does not help the Investigator as it is.** With the same money it opened 75 of 82 required records instead of 62 and passed 44 instead of 42.
4. **The strength of `shared-each-low` in phase 0.5 depended on how tokens are counted.** Under the limits of the product, separate answers passed 38 where the baseline passed 46.
5. **The compact answer failed.** On the same evidence the model reasoned 27% more, 7 pairs of 24 got worse and none better. Low effort with today's format saves 44% of the reasoning, with 2 worse and none better.
6. **Keeping time for the answer failed.** One round of reasoning can take 90 seconds, and no reserve that is checked between rounds survives it.

## Answers to the thirteen questions

Observed numbers are from the development cases unless they say *unseen*. What goes beyond them is marked as interpretation or hypothesis.

| | Question | Answer | Evidence |
|---|---|---|---|
| A | Does separating exploration from the answer improve discovery? | **Slightly, without a better outcome** | At the same limits 70 of 82 required records opened instead of 63, and 47 passes instead of 46 |
| B | Is it useful by itself to prevent early answers? | **No** | There were hardly any: 1 of 24 baseline groups ended by the model's own decision. *Unseen*, 40 of 48 ended so under the money budget, with all required records open in 87 of 88 expectations. Ending early was right there |
| C | Do independent answers help at matched budgets? | **It depends on the budget, and not for the judgment itself** | Same token limit: 33 against 47. Same money: 53 against 44 for the present Investigator, 50 for a joint answer with low effort. *Unseen*, same money: 113 against 109 of 116, at 1.16 times the cost |
| D | How much of `shared-each-low` came from extra capacity? | **Under the limits of the product, all of it** | It passed 55 with its spare allowance, its matched forms 38 under the token limit and 51 with cached tokens at their price. *Interpretation:* what it needs is that repeated reading is not counted in full. An unlimited allowance adds little |
| E | How much does it depend on the cache? | **Fully for its cost, not for its quality** | 82% of input was cached. It needs 54% to cost no more than the matched control on development cases and 93% on unseen ones. Without a cache it costs 1.01 and 1.41 times as much |
| F | Does the compact answer reduce reasoning and keep the contract? | **No** | Reasoning 1.27 (1.08–1.49), 45 passes instead of 51. With low effort 0.67, but the present format with low effort has 0.56 and 50 passes |
| G | Which administrative duties should go to code? | **None more, on this evidence** | [Field by field](fields.md), what code can derive is little. Taking away the rest did not save reasoning |
| H | Does keeping time prevent losses without cutting useful exploration? | **No** | 28 lost Seeds with the reserve, 22 without. Shorter answers prevented them all |
| I | What generalizes? | **Fewer lost Seeds, and no fewer passes. Not the saving, not the speed** | *Unseen* 0 of 210 lost against 13 and 8. Cost 1.16 and 1.11, time 0.93 (0.82–1.07) against the matched control |
| J | Is anything ready for production? | **No** | Both claims missed a frozen criterion |
| K | What needs more research? | Losing no group when a joint answer fails, `gather-low@money`, low effort in the present format, counting cached input at its price | See the [verdicts](#verdicts) |
| L | What is rejected? | The compact form, a reserve of time checked between rounds, separate answers under the present token limit, more room as the only change | See the [verdicts](#verdicts) |
| M | Where to invest next? | **First in the reliability of the answer, then in harder cases with labels confirmed by a person.** Not in local semantic models | See [next](#where-to-invest-next) |

## Verdicts

| Change | Verdict | Why |
|---|---|---|
| Gather, then one answer per Seed with low effort, one budget with cached tokens at their price | **Not confirmed. Keep as a candidate for reliability, not for saving** | No fewer passes and no lost Seed in every complete batch. In the [stopped batch](#runs-that-were-set-aside) one group of `gather-each-low@adjusted` lost its Seeds when a call hung while exploring, so it is no protection against that. Dearer on easier cases, and it relies on the cache |
| Gather, then a joint answer with low effort | **Research next** | Same limits as today: 45 passes against 46 for 0.75 of the cost (0.68–0.84). Same money: 50 against 44. Not run on unseen cases |
| Only gather while exploring | **No use by itself** | One pass more |
| Separate answers under the present token limit | **Rejected** | 8 and 13 passes fewer |
| More tokens, calls or money for the Investigator as it is | **Rejected** | 2 passes more, 15 and 22 lost Seeds |
| Reserve of time by the number of Seeds | **Rejected in this form** | 6 timeouts against 5, 28 lost Seeds against 22 |
| Compact answer, with default or low effort | **Rejected** | More reasoning or fewer passes than the present format, never a pair better |

### Where to invest next

1. **Make the joint answer fail in parts.** *Hypothesis:* if a joint answer is cut off, asking each open Seed alone with low effort from the same evidence keeps the price of the joint answer in the many groups where it works, and the reliability of separate answers in the few where it does not. All its parts exist in the experiment. It was not run.
2. **Bound a single round.** One round of 78 to 96 seconds caused more than half of the timeouts. A limit on its output is simpler than any reserve.
3. **Harder unseen cases with labels that a person has confirmed.** These left little to gain: both controls passed more than 90%.
4. **Programmatic queries and opening of records** only if harder cases show that evidence is missing again. Under the limits of the product that was the main cause of failure here, and more room solved it without any new search.
5. **Local semantic models: no reason yet.** Unseen, 177 of 178 required records were opened without one.

## What was compared

An arm is named by how it explores and answers, and by its budget: `gather-each-low@money` gathers first, gives each Seed its own answer with low effort, and has the budget `money`. The grammar is in [experiment-separation.ts](../../../scripts/experiment-separation.ts).

| Part of the name | Meaning |
|---|---|
| `together` | As the product: in each round the model reads on or gives its answer |
| `gather` | While exploring, the model is told to collect evidence only and to say when nothing more is worth reading. The answer is a separate request |
| `each` | One answer per Seed from the same evidence. The first fills the cache, the others follow at the same time |
| `low` | Low effort in answers and repairs only. The ledger of calls shows that it reached all of them |
| `+scaled` | Exploration stops early enough to leave the answer 15 s and 20 s for each Seed |

| Budget | Limit for the whole group of Seeds | Calls |
|---|---|---:|
| `product` | 60,000 tokens, each counted as one | 10 |
| `adjusted` | 60,000 tokens, a cached one counted as a fiftieth, as its price is | 10 |
| `money` | 1.73 cents, counted from cached, uncached and output tokens | 24 |
| `wide` | 400,000 tokens, each counted as one | 24 |

**Nothing is spared.** The plan, exploration, answers, retries and repairs of a group count against its one budget, and each group has the same 180 seconds. As in the product, the last call may pass the token limit. An answer that no longer fits is refused, and its Seed is lost. Only `shared-each-low` is the arm of phase 0.5 as it was, with its [spare allowance](../reasoning/README.md#execution-allowances) and its [defect of effort](../reasoning/README.md#low-effort-did-not-reach-every-answer). It is a **reproduction, not a matched comparison**.

**Cases.** 12 new scenarios of 12 families with 55 Seeds and 32 labelled expectations (15 ask, 11 none, 6 uncertain), harder than those of phase 0.5. Four more try to confuse references. All were invented by an agent before any run. **No person has confirmed a label.** They are [committed](cases/development/NOTES.md), so they are no holdout. The unseen cases are of another agent and private.

**Settings.** `deepseek-flash`, off-peak hours of one Sunday, 13:21 to 14:59 UTC, local embeddings, the [stable search order](../../../docs/architecture.md#hybrid-memory-projection) in every arm. Two runs of each case and arm, where the research asks for three: the money went into more cases and arms. Two runs of the same arm in two batches show the noise: `together@product` passed 46 of 64 in one and 42 in the other. Differences of less than about five passes mean nothing here.

## A. Separation, at the limits of the product

24 groups and 64 expectations for each arm. [Table](results/separation.md), [json](results/separation.json), [pairs](results/separation-pairs.md).

| | Arm | Passed | All required evidence opened | ...and passed | Lost Seeds of 110 | Reasoning exploring, answering | Cents for a group | ...without a cache | Seconds |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| A0 | `together@product` | 46 | 33/48 | 30 | 8 | 4,899, 12,916 | 1.45 | 1.79 | 101 |
| A1 | `gather@product` | 47 | 38/48 | 32 | 9 | 5,170, 11,851 | 1.39 | 1.79 | 104 |
| A2 | `gather-each@product` | 33 | 24/48 | 19 | 4 | 2,169, 11,362 | 1.12 | 1.66 | 60 |
| A3 | `gather-low@product` | 45 | 34/48 | 29 | 1 | 3,982, 7,666 | 1.09 | 1.48 | 69 |
| A4 | `gather-each-low@product` | 38 | 28/48 | 22 | 1 | 2,309, 8,147 | 0.94 | 1.49 | 49 |
| A5 | `gather-each-low@adjusted` | 51 | 37/48 | 35 | 0 | 5,494, 8,705 | 1.32 | 2.37 | 70 |
| A6 | `shared-each-low`, reproduction | 55 | 40/48 | 39 | 0 | 7,520, 9,616 | 1.55 | 3.02 | 87 |

| Contrast | What it isolates | Observed |
|---|---|---|
| A0, A1 | Only gathering while exploring | One pass more, five more groups of evidence complete. The model asked for 6 required records itself, in A0 for none. In 23 of 24 groups of A0, too, exploration ended by a limit or failure and not by an early answer. So there was hardly an early answer to prevent |
| A1, A2 | One answer per Seed, same limit | 14 fewer. Each answer reads all evidence again, the limit counts that in full, and one round of exploring is left instead of 2.5 |
| A1, A3 | Low effort in the joint answer | Two fewer, which is noise. 35% less reasoning in the answer, a fifth cheaper, a third faster |
| A2, A4 | Low effort in separate answers | Five more, a sixth cheaper |
| A4, A5 | Counting a cached token at its price | 13 more for 0.38 cents more. This is where separate answers become usable |
| A5, A6 | Separate answers that are not charged | Four more, a sixth dearer. A6 made 10.2 calls on average, A5 ended at its 10 calls in 19 of 24 groups |

## B. The same money for everybody

Second batch. `money` is what 95 of 100 groups of A0 cost at most, set before the batch. [Against the product limits](results/budgets.md), [against the same money](results/budgets-money.md), pairs [one](results/budgets-pairs.md) and [two](results/budgets-money-pairs.md).

| Arm | Passed | All required evidence opened | ...and passed | Lost Seeds of 110 | Cents: allowed | used | P95 | without a cache | Seconds |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 42 | 32/48 | 26 | 4 | by tokens | 1.53 | 1.90 | 1.90 | 106 |
| `together@money` | 44 | 42/48 | 30 | 15 | 1.73 | 1.69 | 2.12 | 2.43 | 118 |
| `gather-low@money` | 50 | 41/48 | 34 | 5 | 1.73 | 1.63 | 2.28 | 2.62 | 99 |
| `gather-each-low@money` | **53** | 39/48 | 37 | **0** | 1.73 | **1.30** | 1.57 | 2.46 | **70** |
| `together@wide` | 44 | 40/48 | 31 | 22 | by tokens | 1.61 | 2.58 | 2.76 | 116 |

- **More room alone does not help.** With the same money or the wide limit, the Investigator as it is opened far more of the evidence and passed no more. It explored longer in the same conversation, and then lost whole groups to time and cut-off answers.
- **At the same money, separate answers with low effort passed 9 more** (6 without the best family, 5 scenarios better and 1 worse), for 0.77 of the cost (0.69–0.86) in 0.59 of the time. Against the product limits it is 11 more (8, 7 and 0) for 0.85 of the cost (0.78–0.92).
- **Most of it is not independence.** A joint answer with low effort at the same money passed 50. Separate answers add 3 passes, which is within noise, and something that is not: a fifth less cost, 29% less time and no lost Seed.
- **It depends on the cache.** 82% of its input was cached. To cost no more than `together@money` it needs 54%, and 66% for `together@product`. Without any cache it costs as much as `together@money` (1.01, 0.93–1.11) and 29% more than `together@product`.

**Other ways to match.** The same calls: `gather-each-low@adjusted` had the 10 calls of the product and ended at them in 19 of 24 groups. It still passed 51 against 46. The same clock: every arm had 180 seconds, and separate answers used the least of it.

**Is the judgment itself better if a Seed is answered alone?** This shows no sign of it. On the *same* evidence, [below](#d-a-compact-form-of-the-answer), a joint answer without a clock passed 51 of 64, and the separate answers that collected this evidence passed 51 too. What separate answers buy is time, reliability and cost.

## C. Time

| Arm | Passed | Timeouts | Cut-off answers | Lost Seeds of 110 |
|---|---:|---:|---:|---:|
| C0 `together@wide`, exploration stops at half | 44 | 5 | 2 | 22 |
| C2 `together@wide+scaled`, 95 or 115 s are kept | 42 | 6 | 4 | 28 |
| `gather-each-low@money` | 53 | 0 | 0 | 0 |

**Keeping time did not work.** The clock is read before a round starts, and one round can take most of the unit. In 6 of the 11 runs that timed out in these two arms, a single round reasoned for 78 to 96 seconds until it was cut off, and no reserve remained. In 4 the exploration ended in time and the joint answer still did not finish, once after 114 s. In one the connection failed. What helped is a shorter answer: separate answers with low effort took 8 to 11 s in the median, 32 at most.

Not run: C1, a fixed reserve. All groups had four or five Seeds, for which 100 s and 95 or 115 s are the same thing. C3, the reserve with separate answers: they lost no Seed at 180 s, so nothing was left to save. In that variant a slow answer costs only its own Seed and a repair without time is skipped. This is built and [tested](../../../tests/unit/experiment-separation.test.ts), and was not shown live beyond two pilot runs.

## D. A compact form of the answer

[Who is responsible for each field](fields.md) decides what the compact form leaves out: it keeps every judgment and every choice of evidence, and writes each record once, with its role. Code rebuilds the answer that the Investigator checks today. It reads nothing out of prose.

Every arm answered from the same 24 recorded explorations, and from 8 that try to confuse references. [Table](results/compact.md), [json](results/compact.json), [references](results/compact-references.md).

| | Arm | Passed of 64 | References, of 26 | Reasoning | Cost | Better, worse |
|---|---|---:|---:|---:|---:|---:|
| D0 | `final`, the format of today | 51 | 25 | 1 | 1 | |
| | `low`, the same with low effort | 50 | 24 | 0.56 (0.46–0.67) | 0.54 (0.46–0.62) | 0, 2 |
| D1 | `compact` | 45 | 22 | **1.27 (1.08–1.49)** | 1.19 (1.05–1.34) | 0, 7 |
| D2 | `compact-low` | 45 | 20 | 0.67 (0.57–0.80) | 0.72 (0.62–0.83) | 0, 7 |

- **The compact form made the model reason more, not less.** It shortened what is written, from 1,610 to 1,083 tokens, which is a tenth of the output. Five answers of 24 were cut off, against one.
- **It never did better and lost citations.** Required records that were open were cited 59 times instead of 66. Most of the losses are records that were read and not given a role that supports the answer.
- **Hypothesis:** one role from a fixed list for each record is a decision of its own that the present format does not ask for. The length of the answer was never what cost the reasoning. This was not tested.
- **D3, the compact form live, was not run.** Its best form was worse and dearer than `low` on the same evidence, so a live run could only have confirmed the loss.
- The [31% of phase 0.5](../reasoning/README.md#what-plain-really-removes) came from a form that asked for less. Nothing here suggests that it can be had with the whole contract.

## Unseen cases

24 scenarios of 23 families with 58 expectations, two runs of each, 144 runs in one batch from 14:36 to 14:59 UTC. Another agent wrote the cases, ran them once and handed over totals only. The [criteria](criteria.md#criteria-for-the-unseen-cases) were committed before the first run. No run was lost or repeated. The cases are used up now and are not in this repository, only their [manifest](cases/unseen-manifest.json) with hashes and counts. [Against the matched control](results/unseen-money.md), [against the product limits](results/unseen-product.md), pairs [one](results/unseen-money-pairs.md) and [two](results/unseen-product-pairs.md).

| Arm | Passed of 116 | Missed, needless questions | Lost Seeds of 210 | Cut-off answers | Cents | without a cache | Seconds |
|---|---:|---:|---:|---:|---:|---:|---:|
| `gather-each-low@money` | 113 | 1, 1 | 0 | 0 | 1.28 | 2.65 | 60 |
| `together@money` | 109 | 4, 0 | 13 | 3 | 1.10 | 1.88 | 64 |
| `together@product` | 106 | 3, 0 | 8 | 4 | 1.16 | 1.53 | 69 |

| Criterion | Against `together@money` | Against `together@product` |
|---|---|---|
| 1. Passes. Both controls passed more than 90%, so no more than 3 points fewer | +3.4 points, **holds** | +6.0 points, **holds** |
| 2. Not one family, more scenarios better than worse | +2 without the best family, 3 and 0, **holds** | +5, 5 and 1, **holds** |
| 3. Cost at most 0.90 below 1, or at most 1.00 | 1.16 (1.02–1.33), **missed** | 1.11 (1.00–1.25), **missed** |
| 4. No more missed, needless or lost | Fewer missed and lost, one needless question more, **missed** | The same, **missed** |
| **Claim** | **Not confirmed** | **Not confirmed** |

- **Why the saving went away.** The cost of separate answers hardly changed, 1.30 cents before and 1.28 here. The present Investigator became much cheaper, 1.10 instead of 1.69 with the same budget. *Interpretation:* on easier cases its joint answer is short (5,818 reasoning tokens instead of 10,185), so there is little to save, and reading everything once per Seed still has its price.
- **Where the gain comes from.** All arms had nearly all required evidence open. In the runs with a lost Seed `together@money` passed 1 of 6 and in the others 108 of 110. This split looks at the result first, so it is a hint only: what differs is losing groups, not finding or judging.
- **One needless question** decides criterion 4. That is one of 40, and alone would say little. The cost decides both claims without it.

Passes by category, computed for each expectation by the evaluating agent. Categories overlap, and most are small.

| Category | `gather-each-low@money` | `together@money` | `together@product` |
|---|---:|---:|---:|
| competing-directions | 6/6 | 6/6 | 2/6 |
| conflict | 6/6 | 4/6 | 6/6 |
| cross-repository | 31/32 | 31/32 | 27/32 |
| direct | 8/8 | 7/8 | 7/8 |
| distractors | 32/32 | 30/32 | 32/32 |
| indirect | 39/40 | 36/40 | 34/40 |
| insufficient | 24/24 | 24/24 | 24/24 |
| misleading-first-hit | 12/14 | 11/14 | 10/14 |
| multi-hop | 22/22 | 21/22 | 19/22 |
| needless-question | 38/40 | 38/40 | 37/40 |
| subtle-relation | 6/6 | 4/6 | 5/6 |
| temporal | 14/16 | 14/16 | 13/16 |
| two-hop | 23/24 | 23/24 | 21/24 |
| unrelated-seeds | 16/16 | 16/16 | 12/16 |

## Why expectations failed

Second batch, the 48 expectations of each arm that require a record. *Complete* means that all required records were open.

| Arm | Complete, not passed | of these without any decision | Incomplete, not passed |
|---|---:|---:|---:|
| `together@product` | 6 | 0 | 16 |
| `together@money` | 12 | 2 | 6 |
| `together@wide` | 9 | 6 | 8 |
| `gather-low@money` | 7 | 0 | 7 |
| `gather-each-low@money` | 2 | 0 | 9 |

At the limits of the product, most failures lack evidence. With more room, the evidence is there and the joint answer loses it: by time, by a cut-off, or by a decision that does not cite it. As before, part of this is built into the scoring, which asks a pass to cite the required records.

## Runs that were set aside

| Runs | Why | Decided | Done again | Effect |
|---:|---|---|---|---|
| 16 | Pilot of the harness, two cases | Before | No | None, no result is taken from it |
| 56 | The harness held the final request back twice, so gathering arms explored too little. [Stopped](results/stopped-batch.md) | After a look at the first 52 runs, whose gathering arms ended after one round | The whole batch | It would have made every gathering arm look worse |
| 11 | The spending cap refused calls inside a run | By the recorded error | These runs only | `together@product` had 43 of 64 in the first batch and has 46 |
| 10 | The local embedding model had not loaded, because its hub refused a request | By the recorded error | These runs only | With the cap, `gather-each-low@money` had 50 and has 53, `gather-low@money` 43 and 50 |

Both versions are kept: [first batch](results/separation-as-first-run.md) and [second batch](results/budgets-as-first-run.md) as they first ran. Running only the broken cells again [departs](criteria.md#a-departure-from-these-rules) from the rules. In the second batch the two leading arms are the same in both versions. In the first, the small leads of `gather@product` and `gather-low@product` over the baseline go away with the broken run. No timeout, cut-off, refusal or invalid answer of an arm was set aside.

## Money

8.70 USD by the balance of the provider, 9.23 by our own count, which rounds up. The ceiling was 10. List prices of 27 December 2026, off-peak: 0.003 USD for a million cached input tokens, 0.15 uncached, 0.60 output with its reasoning. No other vendor was called, and no local judge.

| Part | Our count, USD |
|---|---:|
| Pilot | 0.18 |
| Stopped batch | 0.87 |
| A, with the explorations of the reference cases | 2.29 |
| D | 1.19 |
| B and C | 2.67 |
| The 21 runs that were done again, with a few that were stopped at their start | 0.33 |
| Unseen cases | 1.70 |

## Boundaries

| Boundary | State |
|---|---|
| Shared contracts, cognitive core, product code | `git diff` of this change touches neither `src/` nor `contracts/`, `web/` or a migration |
| Harness and Projections | The variants wrap the gateway and the allowance from outside. They name no index and no provider |
| Write authority | As before: the Investigator returns a judgment, and runs of the evaluation write to their own databases |
| Evidence | The compact form is rebuilt from fields only. Tests cover identifiers in a source, a record that is only mentioned, a rejected one, duplicates and two roles |
| Budgets | One allowance for each group, charged for every call. Tests cover refusal, shares and what exploration may not use |
| Defaults of the product | Unchanged |

## Do it again

```sh
bun run eval:investigator run --version 3 --cases evals/investigator/separation/cases/development --out <dir> \
  --experiment budgets --variants together@product,together@money,gather-each-low@money \
  --runs 2 --parallel 8 --ledger <file> --cap <USD>
bun scripts/experiment-separation-report.ts --in <dir> --out <file> --reference together@money --cases evals/investigator/separation/cases/development
bun scripts/experiment-report.ts --in <dir> --out <file> --reference together@money --cases evals/investigator/separation/cases/development
```

The first costs money. The rules and criteria were [written down](criteria.md) before the runs they apply to.
