# snapshots

Written by scripts/experiment-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price. Intervals are 95% bootstrap intervals over whole cases.

Code: ea590426a259bacf2f0da5063e272cf22b5553b6. Reference: `group`. Runs that broke before the first model call and are left out: 0.

## Quality

| Arm | Runs | Pass | Partial | Fail | Reader | Right decision | Missed questions | Needless questions | Paths found | in part | Required evidence opened | cited | All of it opened | Pass of these | Pass without open labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| group | 42 | 36/54 | 4 | 11 | 3 | 38 | 9/36 | 3/16 | 12/16 | 0 | 51/58 | 43/58 | 36/42 | 30/36 | 32/44 |

## Tokens, cost and time per run

| Arm | Calls | Input | of it cached | Output | Reasoning, mean | median | min | max | SD | P95 | Visible | Cost ¢, mean | SD | P95 | ¢ without cache | ¢ per pass | One after the other s | At once s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| group | 4.7 | 34,472 | 26,697 | 14,679 | 12,665 | 8,793 | 2,218 | 35,574 | 9,504 | 30,819 | 2,014 | 1.005 | 0.622 | 2.045 | 1.398 | 1.173 | 65 | 65 |

## Completion

| Arm | Complete runs | Lost Seeds | Answers cut off | Repairs | Units at the token limit | Failed units | Questions per run |
|---|---:|---:|---:|---:|---:|---:|---:|
| group | 38/42 | 17/158 | 5 | 4 | 21/42 | 0 | 0.8 |

## Paired with `group`

Ratios below 1 are less than the reference.

| Arm | Pairs | Cases | Left out, other evidence | Reasoning | Output | Cost | Cost without cache | Time | Better | Worse | Better, firm labels | Worse, firm labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|

## Pass by category

| Category | group |
|---|---:|
| ambiguous | 1/4 |
| conflict | 5/6 |
| cross-repository | 12/14 |
| cross-scope | 2/2 |
| direct | 11/12 |
| distractors | 10/12 |
| exception | 9/10 |
| indirect | 16/28 |
| insufficient | 0/2 |
| larger-collection | 2/2 |
| multi-hop | 4/12 |
| related-seeds | 4/4 |
| temporal | 2/2 |
| two-hop | 7/8 |
| unrelated-seeds | 6/16 |
