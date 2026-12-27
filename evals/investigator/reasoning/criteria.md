# Criteria for the confirmation

Written on 27 December 2026 after the exploratory runs on public cases, and committed before any run on a private set. Nothing here changes afterwards. A result that misses a criterion is reported as missed.

**What is compared.** The control `group`, which is the Investigator as implemented, with the candidates named at the end of this page. Live investigations with their own searches, all Seeds of a capture, default limits, three runs per case, all arms in one batch in a mixed order.

**Step 1, validation.** 8 cases, 17 expectations, so 51 per arm. It chooses at most one candidate. **Step 2, holdout.** The same size, once, with the control and the chosen candidate only. The evaluator returns totals and totals by category, nothing about a case.

A candidate is **supported** if every line holds in both steps:

| | Criterion, against the control in the same step |
|---|---|
| Outcomes | At most 2 of 51 expectations fewer pass |
| Direct questions | None fewer passes |
| Paths, counterevidence and exceptions, each | At most 1 fewer passes |
| Needless questions on cases that expect none | At most 1 more |
| Lost Seeds, and runs without a complete judgment | Not more |
| Reasoning tokens per run | At least 40% fewer, and the whole 95% interval below 1 |
| Cost per run | At least 30% lower, and the whole 95% interval below 1 |

It is **rejected** if it loses more than 4 of 51 expectations, or a direct question in both steps. Anything between is **undecided** and needs more cases.

**What this can show.** Eight cases per step find a large loss. They cannot exclude a small one: if both arms are equally good, a difference of 2 or 3 of 51 is common. "Supported" means that no loss was found at this size, not that there is none.
