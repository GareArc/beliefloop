# Criteria for the confirmation

Written on 27 December 2026 after the exploratory runs on public cases, and committed before any run on a private set. Nothing here changes afterwards. A result that misses a criterion is reported as missed. A first version asked every candidate for 40% fewer reasoning tokens. The live runs then showed two different kinds of candidate, so each now has its own claim. No private result was known at that time.

**What is compared.** The control `group`, the Investigator as implemented, with three candidates. Live investigations with their own searches, all Seeds of a capture, default limits, three runs per case, all arms in one batch in a mixed order.

**Step 1, validation.** 8 cases, 17 expectations, so 51 per arm. **Step 2, holdout.** The same size, once, with the control and one candidate. That is the candidate that holds its claim in step 1. If several do, it is the one with the most passes, then the cheaper one. If none does, it is the one with the most passes that is not rejected, and the holdout then only reports. The evaluator returns totals and totals by category, nothing about a case.

| Candidate | Claim |
|---|---|
| `answers-low` | Exploration as today and a separate answer with low effort: equally good, at least 25% fewer reasoning tokens and at least 15% lower cost per run |
| `shared-each-low` | One exploration, then one answer per Seed with low effort: more expectations pass than in the control, and a run costs no more |
| `low-everywhere` | Low effort in every call: equally good, at least 40% fewer reasoning tokens and at least 30% lower cost per run |

**Equally good** means, against the control of the same step:

| | At most |
|---|---|
| Passed expectations | 2 of 51 fewer |
| Direct questions passed | None fewer |
| Paths, and counterevidence with exceptions, each | 1 fewer |
| Needless questions where none is expected | 1 more |
| Lost Seeds, runs without a complete judgment | None more |

A saving counts only if the whole 95% interval of the paired ratio is below 1. A candidate is **rejected** if it passes more than 4 of 51 fewer. Anything between is **undecided** and needs more cases. The targets of the research brief, 40% fewer reasoning tokens and 30% lower cost, are reported for every candidate.

**What this can show.** Eight cases find a large loss and cannot exclude a small one. The exploratory runs hold an accidental test of that: `reserve` differs from `group` only when an answer is cut off, and still got 3 expectations better, 5 worse and 14% fewer reasoning tokens. So a difference of this size is noise, and the intervals are too narrow with so few cases. "Holds" means that no loss was found at this size.

## Added after step 1 and before step 2

- **The candidate for the holdout is `low-everywhere`.** It is the only one that held its claim in the validation.
- **"Cost" is the billed cost at list prices, with cached input at its own price.** The text above did not say so. The evaluator used it for step 1 and asked. This matters: without the cache the saving of `low-everywhere` in step 1 was 23%, which would miss the 30%. The holdout reports both, and a claim that holds only with the cache is reported as such.
- Nothing else changes: same variants, same limits, three runs per case.
