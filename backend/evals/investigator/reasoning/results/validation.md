# validation

Written by scripts/experiment-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price. Intervals are 95% bootstrap intervals over whole cases.

Code: 3fdec74180e87521db882477fc17c746de643a54. Reference: `group`. Runs that broke before the first model call and are left out: 0.

## Quality

| Arm | Runs | Pass | Partial | Fail | Reader | Right decision | Missed questions | Needless questions | Paths found | in part | Required evidence opened | cited | Pass without open labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| group | 24 | 49/51 | 0 | 2 | 0 | 49 | 2/30 | 0/15 | 13/15 | 1 | 61/63 | 58/63 | 49/51 |
| answers-low | 24 | 50/51 | 1 | 0 | 0 | 51 | 0/30 | 0/15 | 14/15 | 1 | 61/63 | 61/63 | 50/51 |
| low-everywhere | 24 | 50/51 | 0 | 1 | 0 | 50 | 1/30 | 0/15 | 14/15 | 0 | 62/63 | 60/63 | 50/51 |
| shared-each-low | 24 | 51/51 | 0 | 0 | 0 | 51 | 0/30 | 0/15 | 15/15 | 0 | 63/63 | 63/63 | 51/51 |

## Tokens, cost and time per run

| Arm | Calls | Input | of it cached | Output | Reasoning, mean | median | min | max | SD | P95 | Visible | Cost ¢, mean | SD | P95 | ¢ without cache | ¢ per pass | One after the other s | At once s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| group | 4.3 | 32,007 | 23,242 | 11,171 | 8,921 | 8,442 | 1,691 | 22,457 | 5,756 | 21,390 | 2,250 | 0.809 | 0.439 | 1.741 | 1.150 | 0.396 | 50 | 50 |
| answers-low | 5.1 | 41,883 | 32,432 | 9,694 | 7,138 | 6,709 | 1,635 | 14,725 | 3,420 | 11,894 | 2,556 | 0.733 | 0.269 | 1.108 | 1.210 | 0.352 | 43 | 43 |
| low-everywhere | 4.1 | 30,804 | 22,928 | 6,975 | 5,023 | 3,853 | 1,257 | 13,404 | 3,740 | 13,320 | 1,952 | 0.544 | 0.320 | 1.137 | 0.881 | 0.261 | 33 | 33 |
| shared-each-low | 8.9 | 95,297 | 85,168 | 13,396 | 10,206 | 10,310 | 2,064 | 24,034 | 6,530 | 23,152 | 3,190 | 0.981 | 0.540 | 1.901 | 2.233 | 0.462 | 54 | 54 |

## Completion

| Arm | Complete runs | Lost Seeds | Answers cut off | Repairs | Units at the token limit | Failed units | Questions per run |
|---|---:|---:|---:|---:|---:|---:|---:|
| group | 24/24 | 0/87 | 0 | 2 | 13/24 | 0 | 1.4 |
| answers-low | 24/24 | 0/87 | 0 | 1 | 13/24 | 0 | 1.5 |
| low-everywhere | 24/24 | 0/87 | 0 | 1 | 10/24 | 0 | 1.4 |
| shared-each-low | 24/24 | 0/87 | 0 | 7 | 5/24 | 0 | 1.5 |

## Paired with `group`

Ratios below 1 are less than the reference.

| Arm | Pairs | Cases | Left out, other evidence | Reasoning | Output | Cost | Cost without cache | Time | Better | Worse | Better, firm labels | Worse, firm labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| answers-low | 24 | 8 | 0 | 0.80 (0.63–1.07) | 0.87 (0.71–1.11) | 0.91 (0.77–1.11) | 1.05 (0.88–1.30) | 0.86 (0.70–1.10) | 2 | 1 | 2 | 1 |
| low-everywhere | 24 | 8 | 0 | 0.56 (0.44–0.74) | 0.62 (0.52–0.77) | 0.67 (0.58–0.80) | 0.77 (0.69–0.85) | 0.66 (0.57–0.79) | 1 | 0 | 1 | 0 |
| shared-each-low | 24 | 8 | 0 | 1.14 (0.90–1.47) | 1.20 (0.99–1.45) | 1.21 (1.03–1.42) | 1.94 (1.71–2.19) | 1.08 (0.92–1.31) | 2 | 0 | 2 | 0 |

## Pass by category

| Category | group | answers-low | low-everywhere | shared-each-low |
|---|---:|---:|---:|---:|
| conflict | 33/33 | 32/33 | 33/33 | 33/33 |
| counterevidence | 10/12 | 12/12 | 11/12 | 12/12 |
| cross-repository | 19/21 | 20/21 | 20/21 | 21/21 |
| direct | 33/33 | 32/33 | 33/33 | 33/33 |
| distractors | 30/30 | 29/30 | 30/30 | 30/30 |
| exception | 10/12 | 12/12 | 11/12 | 12/12 |
| indirect | 34/36 | 35/36 | 35/36 | 36/36 |
| multi-hop | 16/18 | 17/18 | 17/18 | 18/18 |
| related-seeds | 15/15 | 15/15 | 15/15 | 15/15 |
| two-hop | 21/21 | 21/21 | 21/21 | 21/21 |
| unrelated-seeds | 25/27 | 26/27 | 26/27 | 27/27 |

Categories that hold one scenario only are left out by the evaluator, because they would show the result of a single case. A category counts every expectation of its scenarios, not only the one that gives the name.
