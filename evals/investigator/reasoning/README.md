# Granularity, budget and reasoning of the Investigator, 27 December 2026

How much generative reasoning can be saved by smaller questions, code, better organized evidence and cheap local judgments, without losing quality? The rules of the [retrieval research](../../../docs/retrieval-research.md) apply. Nothing here is active in the product: every variant lives in `scripts/`, and `src/` and `contracts/` are unchanged.

## In short

1. **No variant met its claim on unseen cases, so none is ready to be switched on.** Low effort in every call held its claim on the validation set and missed it on the holdout: quality no worse (49 of 51 against 47), 31% fewer reasoning tokens where 40% was claimed, 24% lower cost where 30% was claimed.
2. **What decides the hard cases is what the exploration opens, not how the final answer reasons.** When all required evidence had been opened, the control passed 34 of 37, the best variant 46 of 47. The control got that far in 37 of 54 questions, the best variant in 47.
3. **One exploration with one answer per Seed was clearly better on the five hard public cases** (58 of 66 against 45) at about the same billed cost. On the easier validation set it cost 21% more and had little to gain (51 of 51 against 49), so it missed its claim. It is the best candidate for more research.
4. **Accurate local hints did not reduce reasoning** (ratio 1.01, 0.87–1.19), and neither did the correct path itself. This gives no reason to integrate a local judge for the final answer.
5. **Turning reasoning off is not safe:** 77% cheaper, but 5 answers got worse and 1 better, mostly at exceptions and controls.

## Answers to the nine questions

| | Question | Answer | Strength |
|---|---|---|---|
| A | Does grouping of Seeds affect quality? | Yes, for groups of unrelated Seeds, and mainly through the shared limit. A Seed alone with a whole limit passed 27 of 33 against 24 of 33 in the group. With only its share of one limit it passed 15 of 33 | Five public cases, three runs each |
| B | Does independent final reasoning help at equal total budget? | Not shown. On the same evidence, one answer per Seed was better twice and never worse in 26 pairs, and as expensive. Live it came with a longer exploration, which explains most of its gain | Two experiments that agree |
| C | How much reasoning can code remove? | Letting code fill in citations and side lists: 31% (20–41%) on the same evidence, with no loss seen. Links found by code: nothing. The first was contradicted once (see [D](#d-organization-of-the-evidence)) and never ran live | Exploratory |
| D | Do accurate local judgments reduce reasoning? | No | 41 pairs, 14 cases |
| E | Is less effort safe for some classes of question? | Low effort: no class of question lost visibly on the same evidence. No reasoning: only direct questions and stated paths of two steps came through | Small counts per class |
| F | How do limits, reasoning and failures relate? | Reasoning grows with the number of Seeds and is not bounded by any limit of ours. It uses up the output allowance of the answer and the time of the unit. The token limit ends exploration early because cached input counts in full | Observed in every experiment |
| G | Does this justify integrating Jev? | No, not for the final answer. Whether it can help exploration to open the right records is open and was not tested | |
| H | What may local assistance cost at most? | Nothing on the measured average. At the favourable end of the interval 0.05 ¢ per unit, see [break-even](#break-even-of-local-assistance) | |
| I | What is ready, what needs research, what is rejected? | See [verdicts](#verdicts) | |

## Verdicts

| Change | Verdict | Why |
|---|---|---|
| Low effort in every call | **Undecided, close.** Needs harder unseen cases and an owner's decision on the smaller saving | Missed its claim on the holdout. The saving itself is real, both intervals are below 1. On the hard public cases equal passes (44 and 45 of 66), 9 better and 10 worse |
| One exploration, one answer per Seed, low effort | **Research next** | Best quality of all, no lost Seed in 30 runs. Mixes three changes that must be taken apart |
| Answer without lists that code can fill in | **Research next** | Largest saving that asks for no less reasoning. Not live yet, and it changes the answer format of the Harness |
| Low effort in the final answer only | **Rejected as a saving of its own** | Missed its claim: 20% fewer tokens, interval includes 1 |
| Counting cached input at its price | **Not alone** | Exploration goes on until the time limit, and a timeout loses every Seed of the unit: 2 of 15 runs |
| Reserve for a second answer without reasoning | **Not shown** | 3 better, 5 worse. Cut-offs are too rare in 15 runs to judge it |
| One investigation per Seed | **Rejected at equal total budget, too expensive otherwise** | 15 of 33, or 33% more cost |
| No reasoning, also with a second try when doubtful | **Rejected** | Quality, and the second try eats the saving: cost ratio 0.89 (0.71–1.09) |
| Shorter instructions | **Rejected** | No saving (0.94), 2 better, 4 worse |
| Hints by code or by a local judge in the final answer | **Rejected on this evidence** | No saving, no better quality |

## What was run

Model `deepseek-flash`, off-peak hours of one Sunday, 10:50 to 12:03 UTC. Local embeddings. Corpus and labels of version 3. Variants are named in [experiment-variants.ts](../../../scripts/experiment-variants.ts).

| Set | What | Runs | Result |
|---|---|---:|---|
| Explorations | 21 cases, twice, as implemented. They supply the frozen evidence | 42 | [table](results/explorations.md), [json](results/explorations.json) |
| Frozen evidence | 14 cases. Every arm of a batch gets the same recorded exploration, and only the final answer is new | 700 | [table](results/frozen.md), [json](results/frozen.json) |
| Robustness | The damaged hints against accurate ones, a part of the above | 112 | [table](results/robustness.md), [json](results/robustness.json) |
| Live | 5 cases of several Seeds, complete investigations | 210 | [table](results/live.md), [json](results/live.json) |
| Validation | 8 private cases, 4 arms, three runs | 96 | [table](results/validation.md), [json](results/validation.json) |
| Holdout | 8 private cases, 2 arms, three runs, once | 48 | [table](results/holdout.md), [json](results/holdout.json) |

**Money.** 8.37 USD by the balance of the provider, 8.61 by our own count, which rounds up. The ceiling was 10. The runner refuses a call that could pass its cap.

**How it was compared.** Runs are paired by case, repetition and, for frozen evidence, by the same first request. Arms of a batch run in a mixed order. Intervals are 95% bootstrap intervals over whole cases, because repetitions of a case are no new cases. Cost is given twice: as billed, and as if nothing had been cached, because arms fill the cache for each other. [criteria.md](criteria.md) was committed before the private runs. Its last section, on what counts as cost, was added after the validation and before the holdout.

**Order.** As recommended in the brief, except that budget variants ran in the same live batch as granularity, so that all share one control, and robustness ran after the other hints.

### What went wrong and was left out

| What | Effect on the results |
|---|---|
| A batch started beside two others used up the connections of the database, and a defect of the variant `shared-each` showed at the same time | 16 live runs are not used. The batch was started anew. A few frozen cells were not recorded and were run afterwards. 13 pilot runs are not used either |
| `plain` read the name F7 in a text as a key of a record | Fixed. 6 runs of one case were set aside and made again. It shows a real risk of letting code read keys out of prose |
| A run broke before its first model call, one failed at the provider | Set aside and made again |
| Paid runs were stopped once on a false alarm about the balance | The missing cells were run afterwards |
| The spending cap refused calls at the end of the last live batch | 9 of 45 runs set aside, and these cells made again. Before that, the best variant looked no better than the control in this batch, because its runs were cut most often |
| **The same recorded searches return other records in another batch.** Records with equal scores are sorted by their random ID | Pairs across batches are left out. The robustness arms had no control in their batch: compared across batches, misleading hints seemed to cost 38% more reasoning. Against the control of their own batch it is 11%, with an interval that includes 1. One more batch with all controls was run |
| The random generator behind the first intervals repeated itself | Replaced and tested. All intervals here come from the new one |

`answers-low` ran live after the other arms, not mixed with them.

## What the provider offers

From the [documentation](https://api-docs.deepseek.com/guides/thinking_mode) and from requests we sent.

| Control | Documented | Seen |
|---|---|---|
| `thinking: {type: "disabled"}` | Yes | No reasoning tokens in 28 runs |
| `reasoning_effort: "low"` | Yes | 42% fewer reasoning tokens in the final answer |
| Default effort | `high` | Not checked. The control sends no such field, as the product does |
| A limit for reasoning alone | None | None. Reasoning counts toward `max_tokens` and can use all of it: answers ended at 20,000 and 24,000 tokens with nothing visible |

So a visible answer cannot be guaranteed by a larger `maxOutputTokens`, and no limit of ours bounds reasoning.

## A: granularity

Live, five cases with four to six Seeds, budget as stated. The first four rows are three runs per case. Control in the same batch: 24 of 33.

| Arm | Budget | Pass | Reasoning | Billed cost | Without cache | Lost Seeds | Time, units at once |
|---|---|---:|---:|---:|---:|---:|---:|
| `solo` | One Seed, whole limit | 27/33 | 1.06 (0.94–1.31) | 1.33 (1.20–1.54) | 2.08 | 0/75 | 0.54 |
| `solo-share` | One Seed, its share of one limit | 15/33 | 0.92 (0.81–1.03) | 0.94 (0.85–1.07) | 0.89 | 1/75 | 0.33 |
| `group-large` | Group, with the limits of all its Seeds | 23/33 | 0.75 (0.58–0.89) | 0.79 (0.68–0.90) | 1.02 | 6/75 | 0.85 |
| `shared-each` | One exploration, one answer per Seed | 28/33 | 0.94 (0.79–1.09) | 1.04 (0.93–1.16) | 1.62 | 0/75 | 0.83 |
| `shared-each-low`, six runs per case | The same, low effort in the answers | 58/66, control 45/66 | 0.81 (0.75–0.88) | 0.94 (0.85–1.03) | 1.57 | 0/150, control 9/150 | 0.75 |

- **More money for the group does not help by itself.** `group-large` may use up to six times the limit, uses less, and is no better.
- **The gain of shared exploration is mostly evidence.** Three things differ from the control: the exploration is told not to answer yet, cached input counts at its price, and each Seed gets its own answer. On frozen evidence, where only the last one differs, the effect is small: 25 of 29 against 23. `count-new-reserve` has the second one and did not gain. The first one is therefore the likely cause and has not been tested alone.
- **Its cost depends on the cache.** It reads the same evidence once per Seed. With a cold cache it costs 57% more.
- Units of at most two or three Seeds, and of related Seeds only, were not run, to stay within the budget. `solo` and `group` are the two ends of that range.

## B: budget

| Arm | Pass | Units at the token limit | Timeouts | Lost Seeds | Billed cost |
|---|---:|---:|---:|---:|---:|
| `group`, same batch | 24/33 | 9/15 | 0 | 3/75 | 1 |
| `count-new` | 19/33 | 1/15 | 2 | 12/75 | 0.74 (0.65–0.85) |
| `reserve` | 24/33 | 12/15 | 0 | 1/75 | 0.88 (0.86–0.89) |
| both | 22/33 | 2/15 | 2 | 12/75 | 0.82 (0.63–0.96) |

- **What the limits protect.** Tokens stand for cost and count a cached token like a new one, although it costs a fiftieth. Calls bound the loop, 180 seconds bound the time, and characters bound the context. Nothing bounds reasoning.
- **The token limit hides the time limit.** Without it the exploration goes on, the answer starts late, and at 180 seconds everything is lost. A limit by price needs a hard stop of the exploration by time that leaves room for the answer. The pacing assumes 1,000 tokens and 1,500 per Seed for an answer. It takes about 3,000 per Seed in reasoning alone.
- `reserve` changes nothing unless an answer is cut off. Its 14% fewer tokens and 5 worse pairs are therefore noise, and show how much noise there is.
- Prices stay out of the cognitive code. The variant weighs tokens in the wrapper around the model.

## C: effort of the final answer

Frozen evidence, 14 cases. Ratios against the final answer as implemented, which passed 97 of 119 with 8,792 reasoning tokens (median 6,070, P95 25,811) and 7 cut-offs in 98 runs.

| Arm | Pass | Reasoning | Billed cost | Better, worse | Cut off | Repairs |
|---|---:|---:|---:|---:|---:|---:|
| `low` | 57/68 | 0.58 (0.49–0.70) | 0.65 (0.55–0.78) | 5, 3 | 0/56 | 1 |
| `none` | 22/34 | 0 | 0.23 (0.19–0.31) | 1, 5 | 0/28 | 11 |
| `short` | 24/34 | 0.94 (0.73–1.20) | 1.03 (0.84–1.27) | 2, 4 | 3/28 | 5 |

| Passed | Direct | Two steps | More steps or unstated | Exception | Temporal | Other scope | Missing facts | Unrelated Seeds |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 21/21 | 27/28 | 31/42 | 32/35 | 6/7 | 6/7 | 1/7 | 17/28 |
| `low` | 12/12 | 15/16 | 18/24 | 19/20 | 4/4 | 4/4 | 1/4 | 10/16 |
| `none` | 6/6 | 7/8 | 8/12 | 6/10 | 1/2 | 2/2 | 0/2 | 5/8 |

An expectation can count in several columns. Missing facts is one case whose label is open.

**Escalation**, computed from the pairs and not run: a cheap answer first, and the full one if code sees a repair, a cut-off, a lost or an open Seed. After `none`, 14 of 25 are asked again. After `low`, 4 of 52, and it gains nothing (51 of 61 against 52).

**Low effort in every call** has two sides. The exploration also gets shorter: on the public cases it opened all required evidence in 34 of 54 questions, the control in 37.

## D: organization of the evidence

[responsibilities.md](responsibilities.md) says what the final answer has to do and which part is local. The variants add hints beside the complete evidence, marked as possibly wrong, or take work away.

| Arm | What it adds or removes | Pass | Reasoning | Better, worse |
|---|---|---:|---:|---:|
| `plain` | Code fills in citations, delivery and what was set aside | 58/68 | 0.69 (0.59–0.80) | 6, 1 |
| `plain-low` | The same with low effort | 27/34 | 0.34 (0.23–0.52) | 0, 1 |
| `links` | Shared names and sources, by code | 27/34 | 1.13 (0.87–1.52) | 2, 1 |
| `local` | Accurate judgments about pairs | 42/51 | 1.01 (0.87–1.19) | 2, 3 |
| `paths` | Paths that code builds from them | 29/34 | 1.13 (0.92–1.43) | 1, 1 |
| `gold-path` | **Privileged:** the path of the label | 30/34 | 0.99 (0.83–1.23) | 1, 0 |
| `combined` | `plain`, `links` and `local` | 28/34 | 0.97 (0.83–1.16) | 1, 2 |
| `each` | One answer per Seed | 28/34 | 0.84 (0.68–1.11) | 2, 0 |

- **The bottleneck is not finding the path in the evidence.** Even the correct path saves nothing. It could hardly improve quality either: with all evidence opened, 82 of 87 already pass without it. A plausible reading is that the model checks a hint against the records and then weighs everything else as before. That is an interpretation. Token counts do not show what was reasoned about.
- **`combined` contradicts `plain`.** With hints added, the saving is gone. Either the hints cost what the format saves, or the saving is smaller than it looks.

**The judgments.** An independent agent gave 384 judgments for the 14 cases (175 different pairs of records), each from its two texts, without the case, the labels or the expected result. No request went to Jev or any new provider. Code chose the pairs by shared names and found only about half of the labelled steps, so a real judge would see no more. The agent read the pairs in batches and may have carried knowledge from one to the next. This is the optimistic end of what a small model can do.

### Wrong hints

| Hints | Pass | Reasoning against accurate hints of the same batch | Needless questions |
|---|---:|---:|---:|
| Accurate, near the Seeds | 27/34 | 1 | 2/10 |
| A third is wrong | 28/34 | 0.76 (0.66–0.91) | 1/10 |
| Nothing about the records that matter | 27/34 | 1.05 (0.82–1.36) | 3/10 |
| False exceptions and conflicts at the Seeds | 27/34 | 1.11 (0.94–1.34) | 2/10 |

In a second batch with a control without hints, wrong and misleading hints passed 16 and 15 of 17, no hints 15, accurate hints 13. So false hints were not adopted here, and accurate ones were no help. Both fit a model that hardly uses them. Fourteen cases cannot exclude rare anchoring.

### Break-even of local assistance

| | |
|---|---|
| Final answer of a unit | 0.60 ¢, of it 0.53 ¢ reasoning |
| Measured change of cost with accurate hints | +4% (−9% to +19%) |
| Most that hints may cost on the average | 0 |
| At the favourable end of the interval | 0.05 ¢ per unit, about 13,000 Jev input tokens at 0.042 USD per million |
| Realistic demand | 25 pairs of about 400 tokens, 0.042 ¢. At the promotional price until 31 December 2026 half of it |
| Compared with low effort | Saves 0.21 ¢ and needs no provider |

Prices are list prices read on 27 December 2026. Preparing the judgments took about 155,000 tokens of the annotating agent. That is a cost of this experiment and not of a product.

## Confirmation

| | Validation: control | `low-everywhere` | `answers-low` | `shared-each-low` | Holdout: control | `low-everywhere` |
|---|---:|---:|---:|---:|---:|---:|
| Pass, of 51 | 49 | 50 | 50 | 51 | 47 | 49 |
| Paths, of 15 | 13 | 14 | 14 | 15 | 12 | 13 |
| Needless questions, lost Seeds | 0, 0 | 0, 0 | 0, 0 | 0, 0 | 0, 0 | 0, 0 |
| Reasoning | 1 | 0.56 (0.44–0.74) | 0.80 (0.63–1.07) | 1.14 (0.90–1.47) | 1 | 0.69 (0.61–0.77) |
| Billed cost | 1 | 0.67 (0.58–0.80) | 0.91 (0.77–1.11) | 1.21 (1.03–1.42) | 1 | 0.76 (0.69–0.81) |
| Cost without cache | 1 | 0.77 (0.69–0.85) | 1.05 (0.88–1.30) | 1.94 (1.71–2.19) | 1 | 0.83 (0.77–0.89) |
| Claim | | Holds | Missed | Missed | | **Missed** |

The holdout is the number to use. The candidate was chosen for its validation result, so that one is probably too good. The holdout is used up and cannot test a later variant.

## Failures

- **Missing evidence.** On the hard cases the control did not pass 21 of 66 expectations. In 17 of them required evidence was never opened, in 3 all of it was, and 1 needs none. On the frozen evidence it did not pass 22 of 119: 11 with missing evidence, 6 that a reader has to judge, 5 with everything opened. Where evidence is missing no answer can pass, because a pass has to cite it.
- **Cut off.** 4 answers of the control in 30 live runs. Nine of its 150 Seeds were lost. With low effort in the answers none was, in 75 live runs.
- **Time.** All 5 timeouts happened in arms whose limit was raised, and each lost six Seeds.
- **Everything opened, still not passed.** Of the 5 on frozen evidence, 3 are `path-exception`, where the evidence holds a rule and its exception. The same case also fails now and then in most other arms.
- **The unstated connection** (`four-changes`) was found in 2 of 6 runs by `shared-each-low` and in none by any other arm.

## Boundaries

| Boundary | Checked |
|---|---|
| Cognitive core, contracts, prompts of the product, schema, HTTP | `git diff` against the base shows no change in `src/`, `contracts/`, `openapi/` or `web/` |
| Harness knows no experiment | Variants wrap the model that the evaluation hands in. [investigation-generic.test.ts](../../../tests/contract/investigation-generic.test.ts) passes unchanged |
| Hints are no evidence | They have no key, cannot be cited, and the records stay complete. Tested in [experiment-variants.test.ts](../../../tests/unit/experiment-variants.test.ts) |
| One result per Seed, exact references | The checks of the product decide, in every arm |
| Privileged information | `gold-path` and `local-incomplete` read labels. No other arm does |
| Nothing is on by default | The product has no switch for any of this |

## Limits

- 14 frozen and 5 live public cases, all synthetic and known to the author of the variants. `four-changes` and `four-changes-stated` differ only in what the records state, so they are hardly two independent cases.
- One agent wrote both private sets. They are easy for the control, which passes 47 and 49 of 51, so they can show a loss and hardly a gain.
- "Pass" means the right decision with the right records. Nobody checked the wording. All labels come from agents.
- One model, one provider, one day, off-peak. The provider can change what stands behind the alias.
- Many arms were compared on few cases without correction, so a single interval that just misses 1 means little.

## Next

1. Write harder unseen cases with several unrelated Seeds, by a person if possible. Without them no gain can be confirmed.
2. Take `shared-each-low` apart: exploration without an early answer, accounting, and separate answers, one at a time.
3. Give exploration a stop by time that leaves room for the answer, then test price-aware accounting again.
4. Run `plain` live, alone and with low effort.
5. Sort equally ranked records by something stable. Today two identical Belief Spaces can show the Investigator different records.
6. Look for local assistance in the choice of what to open, where the misses are, before any provider is integrated.

## Repeat it

```sh
docker compose up -d --wait db && export DEEPSEEK_API_KEY=…     # paid. --cap stops before the ledger passes it
E=evals/investigator/reasoning; HARD=contractor-card-stated,four-changes-stated,four-changes,stall-refund-told,cleanup-target
FROZEN=phone-refund-told,stall-refund-told,cleanup-target,contractor-card-stated,four-changes-stated,publishing-default-alone,path-two-hop,path-two-hop-consistent,path-two-hop-large,path-three-hop,path-temporal,path-exception,path-exception-outside,path-cross-region
bun run eval:investigator run --version 3 --out .inv/base --runs 2 --experiment base --variants group --ledger .inv/ledger.jsonl --cap 1
bun run eval:investigator snapshot --version 3 --out .inv/base --snapshots .inv/snapshots.json
bun run eval:investigator run --version 3 --out .inv/frozen --experiment frozen --variants final,low,none,plain,local --judgments $E/judgments.json --snapshots .inv/snapshots.json --only $FROZEN --runs 2 --ledger .inv/ledger.jsonl --cap 2
bun run eval:investigator run --version 3 --out .inv/live --experiment live --variants group,low-everywhere,shared-each-low --only $HARD --runs 3 --ledger .inv/ledger.jsonl --cap 3
bun scripts/experiment-report.ts --in .inv/frozen --out .inv/frozen-report --reference final      # no key, no database
```

Compare only arms of one batch, each with its own control.
