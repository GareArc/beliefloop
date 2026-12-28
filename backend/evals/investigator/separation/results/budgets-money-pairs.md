# budgets

Written by scripts/experiment-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price. Intervals are 95% bootstrap intervals over whole cases.

Code: 9ea91606a78060c69d9e347235844f8751f20fc3, 0db8bc6af35e4e4a5dcf17df648aab20d7683b09. Reference: `together@money`. Runs that broke before the first model call and are left out: 0.

## Quality

| Arm | Runs | Pass | Partial | Fail | Reader | Right decision | Missed questions | Needless questions | Paths found | in part | Required evidence opened | cited | All of it opened | Pass of these | Pass without open labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| together@money | 24 | 44/64 | 6 | 14 | 0 | 48 | 9/30 | 3/22 | 13/26 | 5 | 75/82 | 58/82 | 42/48 | 30/42 | 44/64 |
| gather-each-low@money | 24 | 53/64 | 7 | 4 | 0 | 60 | 3/30 | 1/22 | 16/26 | 7 | 71/82 | 68/82 | 39/48 | 37/39 | 53/64 |
| gather-low@money | 24 | 50/64 | 6 | 8 | 0 | 55 | 6/30 | 2/22 | 16/26 | 5 | 74/82 | 66/82 | 41/48 | 34/41 | 50/64 |
| together@product | 24 | 42/64 | 8 | 14 | 0 | 49 | 12/30 | 2/22 | 8/26 | 7 | 62/82 | 51/82 | 32/48 | 26/32 | 42/64 |
| together@wide | 24 | 44/64 | 7 | 13 | 0 | 51 | 6/30 | 1/22 | 13/26 | 7 | 73/82 | 59/82 | 40/48 | 31/40 | 44/64 |
| together@wide+scaled | 24 | 42/64 | 2 | 20 | 0 | 44 | 9/30 | 1/22 | 15/26 | 2 | 77/82 | 58/82 | 44/48 | 33/44 | 42/64 |

## Tokens, cost and time per run

| Arm | Calls | Input | of it cached | Output | Reasoning, mean | median | min | max | SD | P95 | Visible | Cost ¢, mean | SD | P95 | ¢ without cache | ¢ per pass | One after the other s | At once s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| together@money | 6.0 | 65,070 | 49,920 | 24,183 | 20,580 | 20,855 | 4,783 | 32,773 | 6,276 | 26,380 | 3,603 | 1.693 | 0.415 | 2.120 | 2.427 | 0.924 | 118 | 118 |
| gather-each-low@money | 9.2 | 95,273 | 78,480 | 17,105 | 13,634 | 13,534 | 9,365 | 18,682 | 2,691 | 18,141 | 3,471 | 1.302 | 0.175 | 1.571 | 2.455 | 0.589 | 70 | 70 |
| gather-low@money | 7.0 | 86,638 | 66,955 | 21,949 | 17,857 | 17,278 | 10,091 | 31,809 | 5,702 | 28,031 | 4,093 | 1.632 | 0.344 | 2.277 | 2.617 | 0.783 | 99 | 99 |
| together@product | 4.5 | 37,930 | 25,216 | 22,244 | 19,324 | 19,010 | 12,245 | 32,902 | 4,855 | 25,612 | 2,920 | 1.533 | 0.296 | 1.901 | 1.904 | 0.876 | 106 | 106 |
| together@wide | 6.6 | 89,232 | 77,728 | 23,625 | 19,887 | 19,842 | 6,545 | 38,901 | 7,739 | 32,231 | 3,738 | 1.613 | 0.526 | 2.579 | 2.756 | 0.880 | 116 | 116 |
| together@wide+scaled | 6.8 | 85,849 | 73,568 | 26,214 | 22,678 | 22,648 | 9,089 | 34,186 | 8,816 | 33,133 | 3,536 | 1.779 | 0.537 | 2.441 | 2.861 | 1.017 | 131 | 131 |

## Completion

| Arm | Complete runs | Lost Seeds | Answers cut off | Repairs | Units at the token limit | Failed units | Questions per run |
|---|---:|---:|---:|---:|---:|---:|---:|
| together@money | 20/24 | 15/110 | 2 | 3 | 18/24 | 1 | 1.5 |
| gather-each-low@money | 24/24 | 0/110 | 0 | 1 | 23/24 | 0 | 1.9 |
| gather-low@money | 23/24 | 5/110 | 0 | 0 | 18/24 | 0 | 1.7 |
| together@product | 23/24 | 4/110 | 2 | 2 | 24/24 | 0 | 1.3 |
| together@wide | 19/24 | 22/110 | 2 | 1 | 0/24 | 5 | 1.5 |
| together@wide+scaled | 18/24 | 28/110 | 4 | 2 | 0/24 | 6 | 1.5 |

## Paired with `together@money`

Ratios below 1 are less than the reference.

| Arm | Pairs | Cases | Left out, other evidence | Reasoning | Output | Cost | Cost without cache | Time | Better | Worse | Better, firm labels | Worse, firm labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| gather-each-low@money | 24 | 12 | 0 | 0.66 (0.58–0.76) | 0.71 (0.63–0.80) | 0.77 (0.69–0.86) | 1.01 (0.93–1.11) | 0.59 (0.51–0.69) | 15 | 3 | 15 | 3 |
| gather-low@money | 24 | 12 | 0 | 0.87 (0.75–0.99) | 0.91 (0.81–1.01) | 0.96 (0.88–1.06) | 1.08 (1.01–1.16) | 0.84 (0.73–0.96) | 11 | 5 | 11 | 5 |
| together@product | 24 | 12 | 0 | 0.94 (0.83–1.07) | 0.92 (0.83–1.03) | 0.91 (0.82–1.00) | 0.78 (0.71–0.87) | 0.90 (0.81–1.01) | 11 | 12 | 11 | 12 |
| together@wide | 24 | 12 | 0 | 0.97 (0.81–1.13) | 0.98 (0.84–1.11) | 0.95 (0.83–1.09) | 1.14 (1.00–1.29) | 0.99 (0.83–1.15) | 10 | 8 | 10 | 8 |
| together@wide+scaled | 24 | 12 | 0 | 1.10 (0.98–1.25) | 1.08 (0.99–1.20) | 1.05 (0.96–1.15) | 1.18 (1.09–1.29) | 1.11 (0.93–1.28) | 9 | 13 | 9 | 13 |

## Pass by category

| Category | together@money | gather-each-low@money | gather-low@money | together@product | together@wide | together@wide+scaled |
|---|---:|---:|---:|---:|---:|---:|
| competing-directions | 1/4 | 2/4 | 2/4 | 2/4 | 2/4 | 2/4 |
| conflict | 6/8 | 6/8 | 7/8 | 5/8 | 7/8 | 7/8 |
| cross-repository | 14/24 | 16/24 | 13/24 | 8/24 | 14/24 | 15/24 |
| cross-scope | 4/4 | 4/4 | 4/4 | 4/4 | 3/4 | 1/4 |
| direct | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| distractors | 16/20 | 19/20 | 19/20 | 14/20 | 13/20 | 14/20 |
| exception | 8/10 | 9/10 | 7/10 | 8/10 | 8/10 | 9/10 |
| false-association | 2/4 | 4/4 | 4/4 | 4/4 | 3/4 | 3/4 |
| first-hit-misleads | 3/4 | 4/4 | 3/4 | 2/4 | 4/4 | 3/4 |
| human review | 2/2 | 2/2 | 2/2 | 2/2 | 1/2 | 0/2 |
| indirect | 13/26 | 16/26 | 16/26 | 8/26 | 13/26 | 15/26 |
| insufficient | 11/12 | 12/12 | 12/12 | 12/12 | 10/12 | 7/12 |
| interference | 3/6 | 5/6 | 4/6 | 5/6 | 5/6 | 3/6 |
| limit | 1/2 | 1/2 | 1/2 | 1/2 | 1/2 | 1/2 |
| multi-hop | 7/14 | 9/14 | 9/14 | 4/14 | 6/14 | 7/14 |
| needless-question | 16/22 | 21/22 | 19/22 | 19/22 | 17/22 | 16/22 |
| related-seeds | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 1/2 |
| shared-evidence | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| similar-entities | 17/24 | 23/24 | 22/24 | 21/24 | 19/24 | 18/24 |
| temporal | 10/12 | 12/12 | 11/12 | 10/12 | 10/12 | 10/12 |
| two-hop | 8/16 | 10/16 | 9/16 | 7/16 | 10/16 | 11/16 |
| unrelated-seeds | 11/18 | 12/18 | 10/18 | 8/18 | 9/18 | 9/18 |
