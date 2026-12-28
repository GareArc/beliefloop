# holdout

Written by scripts/experiment-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price. Intervals are 95% bootstrap intervals over whole cases.

Code: f7b8f3e2745b2179650709e5b9b99a0d322185cb. Reference: `group`. Runs that broke before the first model call and are left out: 0.

## Quality

| Arm | Runs | Pass | Partial | Fail | Reader | Right decision | Missed questions | Needless questions | Paths found | in part | Required evidence opened | cited | Pass without open labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| group | 24 | 47/51 | 1 | 2 | 1 | 48 | 2/30 | 0/15 | 12/15 | 1 | 60/63 | 60/63 | 47/51 |
| low-everywhere | 24 | 49/51 | 2 | 0 | 0 | 51 | 0/30 | 0/15 | 13/15 | 2 | 61/63 | 61/63 | 49/51 |

## Tokens, cost and time per run

| Arm | Calls | Input | of it cached | Output | Reasoning, mean | median | min | max | SD | P95 | Visible | Cost ¢, mean | SD | P95 | ¢ without cache | ¢ per pass | One after the other s | At once s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| group | 4.7 | 37,893 | 27,237 | 12,202 | 9,827 | 9,195 | 2,523 | 17,084 | 4,847 | 16,851 | 2,375 | 0.900 | 0.364 | 1.376 | 1.301 | 0.460 | 54 | 54 |
| low-everywhere | 4.6 | 35,792 | 26,714 | 8,974 | 6,818 | 7,300 | 1,495 | 14,809 | 3,873 | 11,436 | 2,156 | 0.683 | 0.310 | 1.123 | 1.075 | 0.334 | 39 | 39 |

## Completion

| Arm | Complete runs | Lost Seeds | Answers cut off | Repairs | Units at the token limit | Failed units | Questions per run |
|---|---:|---:|---:|---:|---:|---:|---:|
| group | 24/24 | 0/87 | 0 | 1 | 15/24 | 0 | 1.3 |
| low-everywhere | 24/24 | 0/87 | 0 | 1 | 12/24 | 0 | 1.4 |

## Paired with `group`

Ratios below 1 are less than the reference.

| Arm | Pairs | Cases | Left out, other evidence | Reasoning | Output | Cost | Cost without cache | Time | Better | Worse | Better, firm labels | Worse, firm labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| low-everywhere | 24 | 8 | 0 | 0.69 (0.61–0.77) | 0.74 (0.67–0.79) | 0.76 (0.69–0.81) | 0.83 (0.77–0.89) | 0.72 (0.67–0.78) | 3 | 0 | 3 | 0 |

## Pass by category

| Category | group | low-everywhere |
|---|---:|---:|
| conflict | 27/30 | 28/30 |
| counterevidence | 15/15 | 15/15 |
| direct | 27/30 | 28/30 |
| distractors | 29/33 | 31/33 |
| exception | 15/15 | 15/15 |
| indirect | 33/36 | 34/36 |
| multi-hop | 16/18 | 16/18 |
| related-seeds | 14/15 | 15/15 |
| two-hop | 20/21 | 21/21 |
| unrelated-seeds | 25/27 | 25/27 |

Left out by the evaluator, because each covers a single scenario and would show the result of one case: ambiguous, cross-repository, insufficient. A category counts every expectation of its scenarios, not only the one that gives the name.
