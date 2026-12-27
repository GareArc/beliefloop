# frozen

Written by scripts/experiment-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price. Intervals are 95% bootstrap intervals over whole cases.

Code: e2f419674af021b80a8c2a9ec0291c397cc20311. Reference: `local-near`. Runs that broke before the first model call and are left out: 0.

## Quality

| Arm | Runs | Pass | Partial | Fail | Reader | Right decision | Missed questions | Needless questions | Paths found | in part | Required evidence opened | cited | All of it opened | Pass of these | Pass without open labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| local-near | 28 | 27/34 | 1 | 4 | 2 | 29 | 1/22 | 2/10 | 10/12 | 1 | 36/40 | 36/40 | 25/28 | 24/25 | 23/28 |
| local-incomplete | 28 | 27/34 | 1 | 5 | 1 | 28 | 1/22 | 3/10 | 10/12 | 1 | 36/40 | 36/40 | 25/28 | 22/25 | 24/28 |
| local-misleading | 28 | 27/34 | 1 | 4 | 2 | 29 | 1/22 | 2/10 | 10/12 | 1 | 36/40 | 36/40 | 25/28 | 23/25 | 23/28 |
| local-wrong | 28 | 28/34 | 1 | 3 | 2 | 30 | 1/22 | 1/10 | 10/12 | 1 | 36/40 | 36/40 | 25/28 | 24/25 | 23/28 |

## Tokens, cost and time per run

| Arm | Calls | Input | of it cached | Output | Reasoning, mean | median | min | max | SD | P95 | Visible | Cost ¢, mean | SD | P95 | ¢ without cache | ¢ per pass | One after the other s | At once s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| local-near | 1.1 | 7,570 | 5,733 | 10,232 | 9,464 | 7,786 | 1,997 | 41,767 | 7,977 | 18,624 | 768 | 0.643 | 0.502 | 1.423 | 0.727 | 0.667 | 47 | 47 |
| local-incomplete | 1.3 | 8,554 | 6,505 | 10,881 | 9,963 | 8,106 | 1,165 | 24,694 | 6,597 | 19,770 | 918 | 0.686 | 0.438 | 1.449 | 0.781 | 0.711 | 51 | 51 |
| local-misleading | 1.1 | 8,478 | 7,310 | 11,257 | 10,485 | 7,703 | 1,259 | 32,001 | 8,797 | 29,421 | 772 | 0.695 | 0.541 | 1.853 | 0.803 | 0.721 | 52 | 52 |
| local-wrong | 1.0 | 7,385 | 5,618 | 8,011 | 7,191 | 5,481 | 1,433 | 20,560 | 5,091 | 18,294 | 820 | 0.509 | 0.342 | 1.322 | 0.591 | 0.509 | 37 | 37 |

## Completion

| Arm | Complete runs | Lost Seeds | Answers cut off | Repairs | Units at the token limit | Failed units | Questions per run |
|---|---:|---:|---:|---:|---:|---:|---:|
| local-near | 28/28 | 0/80 | 1 | 2 | 0/28 | 0 | 0.9 |
| local-incomplete | 28/28 | 0/80 | 1 | 6 | 0/28 | 0 | 0.9 |
| local-misleading | 28/28 | 0/80 | 4 | 4 | 0/28 | 0 | 0.9 |
| local-wrong | 28/28 | 0/80 | 0 | 1 | 0/28 | 0 | 0.8 |

## Paired with `local-near`

Ratios below 1 are less than the reference.

| Arm | Pairs | Cases | Left out, other evidence | Reasoning | Output | Cost | Cost without cache | Time | Better | Worse | Better, firm labels | Worse, firm labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| local-incomplete | 28 | 14 | 0 | 1.05 (0.82–1.36) | 1.06 (0.85–1.34) | 1.07 (0.86–1.33) | 1.07 (0.88–1.33) | 1.08 (0.86–1.36) | 2 | 2 | 1 | 0 |
| local-misleading | 28 | 14 | 0 | 1.11 (0.94–1.34) | 1.10 (0.95–1.30) | 1.08 (0.93–1.29) | 1.10 (0.96–1.29) | 1.11 (0.96–1.29) | 1 | 1 | 0 | 0 |
| local-wrong | 28 | 14 | 0 | 0.76 (0.66–0.91) | 0.78 (0.69–0.91) | 0.79 (0.69–0.93) | 0.81 (0.73–0.93) | 0.80 (0.71–0.92) | 2 | 1 | 0 | 0 |

## Escalation, computed from the pairs

Each arm answers first. `local-near` answers again if the first answer needed a repair, was cut off, lost a Seed or left one open. Nothing here was run in this order.

| First answer | Asked again | Pass | First answer alone | Reference alone | Reasoning | Cost without cache |
|---|---:|---:|---:|---:|---:|---:|
| local-incomplete | 8/28 | 27/34 | 27 | 27 | 1.48 (1.20–1.72) | 1.49 (1.21–1.71) |
| local-misleading | 4/28 | 26/34 | 27 | 27 | 1.32 (1.07–1.63) | 1.31 (1.09–1.58) |
| local-wrong | 4/28 | 28/34 | 28 | 27 | 1.07 (0.71–1.39) | 1.11 (0.78–1.41) |

## Pass by category

| Category | local-near | local-incomplete | local-misleading | local-wrong |
|---|---:|---:|---:|---:|
| cross-repository | 10/12 | 10/12 | 10/12 | 11/12 |
| cross-scope | 2/2 | 2/2 | 2/2 | 2/2 |
| direct | 6/6 | 6/6 | 6/6 | 6/6 |
| distractors | 7/8 | 7/8 | 8/8 | 8/8 |
| exception | 9/10 | 8/10 | 8/10 | 9/10 |
| indirect | 15/18 | 15/18 | 15/18 | 15/18 |
| insufficient | 0/2 | 1/2 | 0/2 | 0/2 |
| larger-collection | 2/2 | 2/2 | 2/2 | 2/2 |
| multi-hop | 9/12 | 9/12 | 9/12 | 9/12 |
| temporal | 2/2 | 1/2 | 2/2 | 2/2 |
| two-hop | 7/8 | 8/8 | 8/8 | 8/8 |
| unrelated-seeds | 5/8 | 5/8 | 5/8 | 5/8 |
