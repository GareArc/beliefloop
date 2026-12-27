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
