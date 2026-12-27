# Rules and criteria of phase 0.6

## Rules for every comparison

Written on 27 December 2026 before the first complete batch of the development cases.

- **One run** is one group of Seeds of one scenario in one arm. Everything the arm does for the group is charged to that run: exploration, separate answers, retries, repairs.
- **All arms of a comparison run in one batch**, mixed by scenario and repetition, on the code of the [stable search order](../../../docs/architecture.md#hybrid-memory-projection). Nothing is compared with totals of phase 0.5.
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
