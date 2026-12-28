# confirmation

Written by scripts/experiment-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price. Intervals are 95% bootstrap intervals over whole cases.

Code: e0d2faa0bfa9a598e2867abdee1a0889ca33a877. Reference: `together@product`. Runs that broke before the first model call and are left out: 0.

## Quality

| Arm | Runs | Pass | Partial | Fail | Reader | Right decision | Missed questions | Needless questions | Paths found | in part | Required evidence opened | cited | All of it opened | Pass of these | Pass without open labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| together@product | 48 | 106/116 | 6 | 4 | 0 | 110 | 3/52 | 0/40 | 34/40 | 3 | 173/178 | 164/178 | 84/88 | 78/84 | 106/116 |
| gather-each-low@money | 48 | 113/116 | 1 | 2 | 0 | 113 | 1/52 | 1/40 | 39/40 | 0 | 177/178 | 175/178 | 87/88 | 85/87 | 113/116 |
| together@money | 48 | 109/116 | 3 | 4 | 0 | 110 | 4/52 | 0/40 | 38/40 | 0 | 177/178 | 169/178 | 87/88 | 81/87 | 109/116 |

## Tokens, cost and time per run

| Arm | Calls | Input | of it cached | Output | Reasoning, mean | median | min | max | SD | P95 | Visible | Cost ¢, mean | SD | P95 | ¢ without cache | ¢ per pass | One after the other s | At once s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| together@product | 4.5 | 38,109 | 25,352 | 15,969 | 13,287 | 12,773 | 5,035 | 33,071 | 6,027 | 25,214 | 2,682 | 1.157 | 0.382 | 1.869 | 1.530 | 0.524 | 69 | 69 |
| gather-each-low@money | 9.6 | 113,504 | 93,104 | 15,809 | 12,198 | 11,597 | 6,090 | 20,510 | 3,393 | 18,036 | 3,611 | 1.282 | 0.234 | 1.726 | 2.651 | 0.545 | 60 | 60 |
| together@money | 5.6 | 63,947 | 53,069 | 15,425 | 12,299 | 9,749 | 3,837 | 28,124 | 6,699 | 25,634 | 3,126 | 1.105 | 0.448 | 1.896 | 1.885 | 0.486 | 64 | 64 |

## Completion

| Arm | Complete runs | Lost Seeds | Answers cut off | Repairs | Units at the token limit | Failed units | Questions per run |
|---|---:|---:|---:|---:|---:|---:|---:|
| together@product | 46/48 | 8/210 | 4 | 5 | 41/48 | 0 | 1.1 |
| gather-each-low@money | 48/48 | 0/210 | 0 | 6 | 27/48 | 0 | 1.2 |
| together@money | 45/48 | 13/210 | 3 | 2 | 7/48 | 0 | 1.1 |

## Paired with `together@product`

Ratios below 1 are less than the reference.

| Arm | Pairs | Cases | Left out, other evidence | Reasoning | Output | Cost | Cost without cache | Time | Better | Worse | Better, firm labels | Worse, firm labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| gather-each-low@money | 48 | 24 | 0 | 0.92 (0.80–1.07) | 0.99 (0.88–1.13) | 1.11 (1.00–1.25) | 1.73 (1.58–1.91) | 0.86 (0.76–0.99) | 8 | 2 | 8 | 2 |
| together@money | 48 | 24 | 0 | 0.93 (0.82–1.05) | 0.97 (0.88–1.07) | 0.95 (0.87–1.04) | 1.23 (1.14–1.33) | 0.92 (0.84–1.02) | 8 | 5 | 8 | 5 |

The table by category is in the [report](../README.md#unseen-cases). The one written here used the categories of one expectation for its whole scenario.
