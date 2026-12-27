# budgets

Written by scripts/experiment-separation-report.ts. Reference: `together@money`. Code: 9ea9160, 0db8bc6. One run is one group of Seeds. Cost is the list price off-peak. Ratios have 95% bootstrap intervals over whole cases.

## Outcomes

| Arm | Runs | Pass | Partial | Fail | Reader | Ask | None | Uncertain | Missed questions | Needless questions | By scenario | By family | Net gain | without the best family | Scenarios better, worse |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 24 | 44/64 | 6 | 14 | 0 | 17/30 | 16/22 | 11/12 | 9/30 | 3/22 | 67% | 67% | – | – | – |
| `gather-each-low@money` | 24 | 53/64 | 7 | 4 | 0 | 20/30 | 21/22 | 12/12 | 3/30 | 1/22 | 83% | 83% | 9 | 6 | 5, 1 |
| `gather-low@money` | 24 | 50/64 | 6 | 8 | 0 | 19/30 | 19/22 | 12/12 | 6/30 | 2/22 | 79% | 79% | 6 | 2 | 4, 2 |
| `together@product` | 24 | 42/64 | 8 | 14 | 0 | 11/30 | 19/22 | 12/12 | 12/30 | 2/22 | 65% | 65% | -2 | -4 | 3, 4 |
| `together@wide` | 24 | 44/64 | 7 | 13 | 0 | 17/30 | 17/22 | 10/12 | 6/30 | 1/22 | 67% | 67% | 0 | -2 | 2, 2 |
| `together@wide+scaled` | 24 | 42/64 | 2 | 20 | 0 | 19/30 | 16/22 | 7/12 | 9/30 | 1/22 | 64% | 64% | -2 | -6 | 5, 4 |

## How far the required evidence got

| Arm | Required | Returned | Opened | by the model | For its Seed | Presented | Cited | All of it opened | Pass of these | Middle record opened | End opened after it | Paths found |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 82 | 77 | 75 | 8 | 72 | 75 | 58 | 42/48 | 30/42 | 24/26 | 20/24 | 13/26 |
| `gather-each-low@money` | 82 | 75 | 71 | 2 | 70 | 71 | 68 | 39/48 | 37/39 | 25/26 | 18/25 | 16/26 |
| `gather-low@money` | 82 | 75 | 74 | 5 | 74 | 74 | 66 | 41/48 | 34/41 | 25/26 | 19/25 | 16/26 |
| `together@product` | 82 | 69 | 62 | 1 | 59 | 62 | 51 | 32/48 | 26/32 | 19/26 | 11/19 | 8/26 |
| `together@wide` | 82 | 75 | 73 | 5 | 71 | 73 | 59 | 40/48 | 31/40 | 25/26 | 18/25 | 13/26 |
| `together@wide+scaled` | 82 | 78 | 77 | 7 | 77 | 77 | 58 | 44/48 | 33/44 | 25/26 | 22/25 | 15/26 |

## Allowed and used, per group

Units of the token limit: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Token limit | Call limit | Calls, mean | max | Raw, mean | max | Adjusted, mean | Price units, mean | max | Runs over the token limit | Calls refused |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 115,000 price | 24 | 6.0 | 8 | 89,253 | 131,235 | 40,332 | 112,880 | 158,391 | 12 | 3 |
| `gather-each-low@money` | 115,000 price | 24 | 9.2 | 11 | 112,378 | 144,237 | 35,468 | 86,783 | 106,619 | 0 | 1 |
| `gather-low@money` | 115,000 price | 24 | 7.0 | 11 | 108,587 | 158,317 | 42,971 | 108,819 | 172,442 | 7 | 2 |
| `together@product` | 60,000 raw | 10 | 4.5 | 6 | 60,174 | 77,061 | 35,462 | 102,194 | 157,468 | 13 | 1 |
| `together@wide` | 400,000 raw | 24 | 6.6 | 9 | 112,857 | 190,162 | 36,683 | 107,558 | 179,180 | 0 | 0 |
| `together@wide+scaled` | 400,000 raw | 24 | 6.8 | 9 | 112,064 | 154,865 | 39,967 | 118,611 | 173,246 | 0 | 0 |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 1.69 | 1.72 | 0.66 | 2.38 | 0.42 | 2.12 | 2.43 | 77% | 0.92 | 0.43 | – | 118 | 160 | 180 |
| `gather-each-low@money` | 1.30 | 1.35 | 1.02 | 1.60 | 0.18 | 1.57 | 2.46 | 82% | 0.59 | 0.28 | 54% | 70 | 92 | 93 |
| `gather-low@money` | 1.63 | 1.62 | 1.18 | 2.59 | 0.34 | 2.28 | 2.62 | 77% | 0.78 | 0.37 | 72% | 99 | 137 | 138 |
| `together@product` | 1.53 | 1.53 | 1.09 | 2.36 | 0.30 | 1.90 | 1.90 | 66% | 0.88 | 0.35 | 38% | 106 | 130 | 161 |
| `together@wide` | 1.61 | 1.61 | 0.74 | 2.69 | 0.53 | 2.58 | 2.76 | 87% | 0.88 | 0.44 | 81% | 116 | 180 | 180 |
| `together@wide+scaled` | 1.78 | 1.80 | 0.94 | 2.60 | 0.54 | 2.44 | 2.86 | 86% | 1.02 | 0.52 | 93% | 131 | 180 | 180 |

## Exploring and answering, per group

| Arm | Rounds | Reasoning, all | exploring | answering | Ratio exploring | Ratio answering | Visible output | ¢ exploring | ¢ answering |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 3.7 | 20,580 | 10,395 | 10,185 | – | – | 3,603 | 0.92 | 0.78 |
| `gather-each-low@money` | 3.5 | 13,634 | 6,345 | 7,289 | 0.61 (0.45–0.82) | 0.72 (0.56–0.96) | 3,471 | 0.63 | 0.67 |
| `gather-low@money` | 4.8 | 17,857 | 9,403 | 8,453 | 0.90 (0.67–1.22) | 0.83 (0.63–1.10) | 4,093 | 0.87 | 0.76 |
| `together@product` | 2.5 | 19,324 | 6,045 | 13,279 | 0.58 (0.38–0.87) | 1.30 (1.02–1.75) | 2,920 | 0.56 | 0.98 |
| `together@wide` | 3.5 | 19,887 | 13,817 | 6,070 | 1.33 (1.03–1.66) | 0.60 (0.45–0.84) | 3,738 | 1.13 | 0.49 |
| `together@wide+scaled` | 3.3 | 22,678 | 15,374 | 7,305 | 1.48 (1.13–1.91) | 0.72 (0.49–1.01) | 3,536 | 1.21 | 0.57 |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | tokens 18, the model was done 5, failed: timeout 1 | – | 15/110 | 4 | 14 | 2 | 3 | 0 | 1 | 3 |
| `gather-each-low@money` | tokens 23, the model was done 1 | answered 109, refused 1 | 0/110 | 0 | 14 | 0 | 1 | 0 | 0 | 0 |
| `gather-low@money` | tokens 18, the model was done 5, time 1 | – | 5/110 | 1 | 12 | 0 | 0 | 0 | 0 | 0 |
| `together@product` | tokens 24 | – | 4/110 | 1 | 16 | 2 | 2 | 0 | 0 | 0 |
| `together@wide` | the model was done 15, failed: timeout 5, time 4 | – | 22/110 | 5 | 11 | 2 | 1 | 0 | 5 | 6 |
| `together@wide+scaled` | the model was done 11, failed: timeout 6, time 6, context 1 | – | 28/110 | 6 | 9 | 4 | 2 | 0 | 6 | 6 |
