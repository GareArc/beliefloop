# Rules and criteria of phase 0.6

## Rules for every comparison

Written on 27 December 2026 before the first complete batch of the development cases.

- **One run** is one group of Seeds of one scenario in one arm. Everything the arm does for the group is charged to that run: exploration, separate answers, retries, repairs.
- **All arms of a comparison run in one batch**, mixed by scenario and repetition, on the code of the [stable search order](../../../../docs/architecture.md#hybrid-memory-projection). Nothing is compared with totals of phase 0.5.
- **An outcome counts as it is.** A timeout, a used-up allowance, a refused call, a cut-off or invalid answer and a lost Seed are results of the arm. None is left out or run again.
- **A failure of the provider**, which is a call that ends as unavailable and has no usage, also counts. The report shows once more what changes without the runs it hit.
- **Set aside and run again** is only what the experiment itself broke: a defect of the harness, or a database that failed before the first model call. Then all arms of the batch run again, and the ledger of excluded runs names the reason.
- **Pass** means the right decision with every required record cited, by the scoring of the Investigator evaluation, unchanged. `reader` is neither a pass nor a failure.
- **Repetitions are no independent observations.** Intervals resample whole scenarios. Gains are given by expectation, by scenario and by family, and without the family that gained most.
- Arms were chosen on the development cases, so results there are exploratory, whatever their interval.

## Settings taken from the first batch

Set after the batch of experiment A and before any run of experiments B and C.

| Setting | Value | From |
|---|---|---|
| Money for each group, `money` | 1.73 cents at list price off-peak, counted with cached, uncached and output tokens | What 95 of 100 groups of the baseline cost at most |
| Fixed time kept for the answer | 100 s of 180 s | 90 of 100 joint answers of the baseline took up to 101 s |
| Time kept by number of Seeds | 15 s and 20 s for each Seed | The same, and 34 s for 90 of 100 answers to one Seed |

## A departure from these rules

Written after the batches of experiments A and B, and before the runs named here were done again.

21 of 312 runs were broken by the experiment itself. In 11, the cap on spending refused a call, which looks like an unavailable provider. In 10, all at the start of the second batch, the local embedding model had not loaded and some searches failed. The rules ask to run whole batches again. That would cost the money of the confirmation, so only these 21 runs were done again, with the same arm, scenario and place. They were chosen by the recorded error and not by their result, and the report shows both versions. Since then the cap stops a batch between two runs, and a batch starts only with the model loaded.

## Criteria for the unseen cases

Frozen on 27 December 2026, before any run on these cases. 24 scenarios of 23 families with 58 expectations, written by another agent, which also runs them. Whoever wrote the variants has seen only counts and file hashes. Three arms, two repetitions, one mixed batch, 144 runs.

| Arm | Why |
|---|---|
| `gather-each-low@money` | The candidate: explore first, then one answer per Seed with low effort. Everything is charged to one budget of 1.73 cents for the group |
| `together@money` | The Investigator as it is, with the same budget counted in the same way. **The matched control** |
| `together@product` | The Investigator as it is, with the limits of the product |

**Claim 1, against the matched control.** All must hold:

1. At least 5 percentage points more expectations passed.
2. The gain is not one family: without the family that gains most, still no fewer passes. More scenarios better than worse.
3. Cost ratio at most 0.90, and its 95% interval below 1.
4. No more missed questions, no more needless questions and no more lost Seeds.

**Claim 2, against the product limits.** All must hold: points 1, 2 and 4 of claim 1, and a cost ratio of at most 1.00.

**If a control passes more than 90%**, too little is left to gain. Then point 1 becomes: no more than 3 percentage points fewer. The report says that this shows less.

**Observed, no criterion:** cost without a cache, time, evidence stages, reasoning for exploring and answering, categories.

**After the run** nothing is tuned and run again on these cases. A claim that misses one point is not confirmed, and the report names the point.

Not confirmed on unseen cases, whatever happens: `gather-low@money`, both clocks, the compact answer. They were not chosen, for the reasons in the report.
