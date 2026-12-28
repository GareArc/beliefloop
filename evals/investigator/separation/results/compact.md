# compact

Written by scripts/experiment-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price. Intervals are 95% bootstrap intervals over whole cases.

Code: f9c6662c46008df696fbdbb93366193dca55dd1f. Reference: `final`. Runs that broke before the first model call and are left out: 0.

## Quality

| Arm | Runs | Pass | Partial | Fail | Reader | Right decision | Missed questions | Needless questions | Paths found | in part | Required evidence opened | cited | All of it opened | Pass of these | Pass without open labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| final | 24 | 51/64 | 8 | 5 | 0 | 59 | 5/30 | 0/22 | 14/26 | 9 | 70/82 | 66/82 | 37/48 | 35/37 | 51/64 |
| compact | 24 | 45/64 | 9 | 10 | 0 | 53 | 8/30 | 2/22 | 12/26 | 7 | 70/82 | 59/82 | 37/48 | 29/37 | 45/64 |
| compact-low | 24 | 45/64 | 10 | 9 | 0 | 55 | 7/30 | 1/22 | 11/26 | 9 | 70/82 | 65/82 | 37/48 | 30/37 | 45/64 |
| low | 24 | 50/64 | 7 | 7 | 0 | 57 | 6/30 | 1/22 | 13/26 | 7 | 70/82 | 65/82 | 37/48 | 34/37 | 50/64 |

## Tokens, cost and time per run

| Arm | Calls | Input | of it cached | Output | Reasoning, mean | median | min | max | SD | P95 | Visible | Cost ¢, mean | SD | P95 | ¢ without cache | ¢ per pass | One after the other s | At once s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| final | 1.2 | 11,957 | 3,872 | 15,799 | 14,189 | 14,085 | 6,107 | 29,637 | 4,593 | 20,516 | 1,610 | 1.070 | 0.288 | 1.556 | 1.127 | 0.504 | 80 | 80 |
| compact | 1.3 | 12,846 | 4,709 | 19,115 | 18,031 | 15,284 | 6,314 | 40,000 | 7,883 | 32,827 | 1,083 | 1.270 | 0.467 | 2.141 | 1.340 | 0.678 | 104 | 104 |
| compact-low | 1.2 | 11,494 | 2,997 | 10,691 | 9,567 | 8,190 | 4,085 | 23,321 | 4,513 | 17,300 | 1,124 | 0.770 | 0.302 | 1.289 | 0.814 | 0.411 | 58 | 58 |
| low | 1.2 | 11,279 | 10,747 | 9,417 | 8,017 | 7,784 | 3,048 | 14,664 | 3,415 | 14,425 | 1,400 | 0.576 | 0.220 | 0.987 | 0.734 | 0.277 | 51 | 51 |

## Completion

| Arm | Complete runs | Lost Seeds | Answers cut off | Repairs | Units at the token limit | Failed units | Questions per run |
|---|---:|---:|---:|---:|---:|---:|---:|
| final | 24/24 | 0/110 | 1 | 5 | 0/24 | 0 | 1.6 |
| compact | 23/24 | 4/110 | 5 | 6 | 0/24 | 0 | 1.5 |
| compact-low | 24/24 | 0/110 | 0 | 4 | 0/24 | 0 | 1.5 |
| low | 24/24 | 0/110 | 0 | 3 | 0/24 | 0 | 1.6 |

## Paired with `final`

Ratios below 1 are less than the reference.

| Arm | Pairs | Cases | Left out, other evidence | Reasoning | Output | Cost | Cost without cache | Time | Better | Worse | Better, firm labels | Worse, firm labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| compact | 24 | 12 | 0 | 1.27 (1.08–1.49) | 1.21 (1.05–1.39) | 1.19 (1.05–1.34) | 1.19 (1.05–1.35) | 1.29 (1.13–1.48) | 0 | 7 | 0 | 7 |
| compact-low | 24 | 12 | 0 | 0.67 (0.57–0.80) | 0.68 (0.58–0.79) | 0.72 (0.62–0.83) | 0.72 (0.63–0.83) | 0.72 (0.59–0.87) | 0 | 7 | 0 | 7 |
| low | 24 | 12 | 0 | 0.56 (0.46–0.67) | 0.60 (0.50–0.69) | 0.54 (0.46–0.62) | 0.65 (0.57–0.74) | 0.64 (0.54–0.73) | 0 | 2 | 0 | 2 |

## Escalation, computed from the pairs

Each arm answers first. `final` answers again if the first answer needed a repair, was cut off, lost a Seed or left one open. Nothing here was run in this order.

| First answer | Asked again | Pass | First answer alone | Reference alone | Reasoning | Cost without cache |
|---|---:|---:|---:|---:|---:|---:|
| compact | 16/24 | 50/64 | 45 | 51 | 1.97 (1.63–2.30) | 1.88 (1.59–2.16) |
| compact-low | 15/24 | 50/64 | 45 | 51 | 1.33 (1.03–1.62) | 1.37 (1.08–1.64) |
| low | 15/24 | 51/64 | 50 | 51 | 1.15 (0.86–1.43) | 1.24 (0.97–1.51) |

## Pass by category

| Category | final | compact | compact-low | low |
|---|---:|---:|---:|---:|
| competing-directions | 1/4 | 1/4 | 1/4 | 1/4 |
| conflict | 6/8 | 5/8 | 6/8 | 6/8 |
| cross-repository | 16/24 | 12/24 | 13/24 | 15/24 |
| cross-scope | 4/4 | 4/4 | 4/4 | 4/4 |
| direct | 2/2 | 2/2 | 2/2 | 2/2 |
| distractors | 17/20 | 15/20 | 16/20 | 17/20 |
| exception | 10/10 | 7/10 | 9/10 | 10/10 |
| false-association | 4/4 | 4/4 | 4/4 | 4/4 |
| first-hit-misleads | 4/4 | 3/4 | 4/4 | 4/4 |
| human review | 2/2 | 2/2 | 2/2 | 2/2 |
| indirect | 14/26 | 12/26 | 10/26 | 13/26 |
| insufficient | 12/12 | 12/12 | 11/12 | 12/12 |
| interference | 5/6 | 3/6 | 4/6 | 5/6 |
| limit | 0/2 | 0/2 | 0/2 | 0/2 |
| multi-hop | 7/14 | 5/14 | 6/14 | 6/14 |
| needless-question | 21/22 | 18/22 | 20/22 | 21/22 |
| related-seeds | 2/2 | 2/2 | 1/2 | 2/2 |
| shared-evidence | 4/4 | 4/4 | 4/4 | 4/4 |
| similar-entities | 24/24 | 22/24 | 22/24 | 24/24 |
| temporal | 12/12 | 11/12 | 12/12 | 12/12 |
| two-hop | 11/16 | 9/16 | 8/16 | 11/16 |
| unrelated-seeds | 10/18 | 9/18 | 6/18 | 9/18 |
