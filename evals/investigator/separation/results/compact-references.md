# compact-references

Written by scripts/experiment-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price. Intervals are 95% bootstrap intervals over whole cases.

Code: f9c6662c46008df696fbdbb93366193dca55dd1f. Reference: `final`. Runs that broke before the first model call and are left out: 0.

## Quality

| Arm | Runs | Pass | Partial | Fail | Reader | Right decision | Missed questions | Needless questions | Paths found | in part | Required evidence opened | cited | All of it opened | Pass of these | Pass without open labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| final | 8 | 25/26 | 1 | 0 | 0 | 25 | 0/12 | 0/10 | 8/8 | 0 | 40/40 | 38/40 | 22/22 | 21/22 | 25/26 |
| compact | 8 | 22/26 | 4 | 0 | 0 | 24 | 0/12 | 0/10 | 8/8 | 0 | 40/40 | 34/40 | 22/22 | 18/22 | 22/26 |
| compact-low | 8 | 20/26 | 6 | 0 | 0 | 25 | 0/12 | 0/10 | 6/8 | 2 | 40/40 | 33/40 | 22/22 | 16/22 | 20/26 |
| low | 8 | 24/26 | 2 | 0 | 0 | 24 | 0/12 | 0/10 | 8/8 | 0 | 40/40 | 36/40 | 22/22 | 20/22 | 24/26 |

## Tokens, cost and time per run

| Arm | Calls | Input | of it cached | Output | Reasoning, mean | median | min | max | SD | P95 | Visible | Cost ¢, mean | SD | P95 | ¢ without cache | ¢ per pass | One after the other s | At once s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| final | 1.1 | 8,148 | 4,160 | 10,688 | 9,453 | 9,065 | 4,255 | 15,266 | 3,668 | 15,266 | 1,235 | 0.702 | 0.240 | 1.073 | 0.763 | 0.225 | 54 | 54 |
| compact | 1.3 | 8,633 | 3,312 | 12,411 | 11,411 | 11,654 | 4,928 | 16,044 | 3,445 | 16,044 | 1,000 | 0.825 | 0.217 | 1.101 | 0.874 | 0.300 | 78 | 78 |
| compact-low | 1.3 | 8,907 | 3,616 | 8,246 | 7,363 | 5,558 | 3,071 | 15,948 | 4,213 | 15,948 | 883 | 0.575 | 0.278 | 1.179 | 0.628 | 0.230 | 51 | 51 |
| low | 1.0 | 8,148 | 2,672 | 6,778 | 5,647 | 4,836 | 1,827 | 11,557 | 3,647 | 11,557 | 1,131 | 0.490 | 0.231 | 0.834 | 0.529 | 0.163 | 34 | 34 |

## Completion

| Arm | Complete runs | Lost Seeds | Answers cut off | Repairs | Units at the token limit | Failed units | Questions per run |
|---|---:|---:|---:|---:|---:|---:|---:|
| final | 8/8 | 0/30 | 0 | 0 | 0/8 | 0 | 2.0 |
| compact | 8/8 | 0/30 | 0 | 1 | 0/8 | 0 | 2.0 |
| compact-low | 8/8 | 0/30 | 0 | 1 | 0/8 | 0 | 1.8 |
| low | 8/8 | 0/30 | 0 | 0 | 0/8 | 0 | 2.0 |

## Paired with `final`

Ratios below 1 are less than the reference.

| Arm | Pairs | Cases | Left out, other evidence | Reasoning | Output | Cost | Cost without cache | Time | Better | Worse | Better, firm labels | Worse, firm labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| compact | 8 | 4 | 0 | 1.21 (0.94–1.56) | 1.16 (0.92–1.46) | 1.18 (0.93–1.48) | 1.14 (0.93–1.40) | 1.43 (1.16–1.66) | 0 | 3 | 0 | 3 |
| compact-low | 8 | 4 | 0 | 0.78 (0.50–1.26) | 0.77 (0.52–1.19) | 0.82 (0.58–1.20) | 0.82 (0.58–1.19) | 0.94 (0.62–1.29) | 0 | 5 | 0 | 5 |
| low | 8 | 4 | 0 | 0.60 (0.41–0.76) | 0.63 (0.46–0.78) | 0.70 (0.52–0.86) | 0.69 (0.55–0.82) | 0.62 (0.49–0.79) | 0 | 1 | 0 | 1 |

## Escalation, computed from the pairs

Each arm answers first. `final` answers again if the first answer needed a repair, was cut off, lost a Seed or left one open. Nothing here was run in this order.

| First answer | Asked again | Pass | First answer alone | Reference alone | Reasoning | Cost without cache |
|---|---:|---:|---:|---:|---:|---:|
| compact | 5/8 | 24/26 | 22 | 25 | 1.96 (1.67–2.15) | 1.87 (1.48–2.05) |
| compact-low | 5/8 | 24/26 | 20 | 25 | 1.53 (1.20–1.79) | 1.55 (1.19–1.78) |
| low | 4/8 | 25/26 | 24 | 25 | 1.23 (0.68–1.58) | 1.30 (0.76–1.65) |

## Pass by category

| Category | final | compact | compact-low | low |
|---|---:|---:|---:|---:|
| conflict | 4/4 | 4/4 | 4/4 | 4/4 |
| exception | 2/2 | 2/2 | 1/2 | 2/2 |
| human review | 2/2 | 2/2 | 2/2 | 2/2 |
| indirect | 8/8 | 8/8 | 6/8 | 8/8 |
| insufficient | 4/4 | 4/4 | 4/4 | 4/4 |
| needless-question | 9/10 | 6/10 | 6/10 | 8/10 |
| ref-alternative | 2/2 | 2/2 | 2/2 | 2/2 |
| ref-ambiguous | 4/4 | 4/4 | 4/4 | 4/4 |
| ref-counterevidence | 7/8 | 6/8 | 6/8 | 6/8 |
| ref-duplicate | 7/8 | 6/8 | 6/8 | 6/8 |
| ref-identifiers | 14/14 | 12/14 | 10/14 | 14/14 |
| ref-qualifying | 2/2 | 2/2 | 1/2 | 2/2 |
| ref-rejected | 6/6 | 4/6 | 4/6 | 6/6 |
| ref-shared | 8/8 | 8/8 | 6/8 | 8/8 |
| similar-entities | 2/2 | 0/2 | 0/2 | 2/2 |
| temporal | 8/8 | 8/8 | 8/8 | 8/8 |
