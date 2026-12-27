# confirmation

Written by scripts/experiment-separation-report.ts. Reference: `together@product`. Code: e0d2faa. One run is one group of Seeds. Cost is the list price off-peak. Ratios have 95% bootstrap intervals over whole cases.

## Outcomes

| Arm | Runs | Pass | Partial | Fail | Reader | Ask | None | Uncertain | Missed questions | Needless questions | By scenario | By family | Net gain | without the best family | Scenarios better, worse |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 48 | 106/116 | 6 | 4 | 0 | 45/52 | 37/40 | 24/24 | 3/52 | 0/40 | 90% | 91% | – | – | – |
| `gather-each-low@money` | 48 | 113/116 | 1 | 2 | 0 | 51/52 | 38/40 | 24/24 | 1/52 | 1/40 | 97% | 98% | 7 | 5 | 5, 1 |
| `together@money` | 48 | 109/116 | 3 | 4 | 0 | 47/52 | 38/40 | 24/24 | 4/52 | 0/40 | 93% | 95% | 3 | 1 | 4, 3 |

## How far the required evidence got

| Arm | Required | Returned | Opened | by the model | For its Seed | Presented | Cited | All of it opened | Pass of these | Middle record opened | End opened after it | Paths found |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 178 | 175 | 173 | 15 | 172 | 173 | 164 | 84/88 | 78/84 | 37/38 | 34/37 | 34/40 |
| `gather-each-low@money` | 178 | 178 | 177 | 12 | 177 | 177 | 175 | 87/88 | 85/87 | 38/38 | 37/38 | 39/40 |
| `together@money` | 178 | 177 | 177 | 15 | 177 | 177 | 169 | 87/88 | 81/87 | 38/38 | 37/38 | 38/40 |

## Allowed and used, per group

Units of the token limit: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Token limit | Call limit | Calls, mean | max | Raw, mean | max | Adjusted, mean | Price units, mean | max | Runs over the token limit | Calls refused |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 60,000 raw | 10 | 4.5 | 6 | 54,078 | 76,056 | 29,233 | 77,140 | 154,937 | 15 | 2 |
| `gather-each-low@money` | 115,000 price | 24 | 9.6 | 12 | 129,312 | 167,451 | 38,071 | 85,496 | 124,869 | 3 | 3 |
| `together@money` | 115,000 price | 24 | 5.6 | 11 | 79,372 | 172,414 | 27,364 | 73,639 | 129,427 | 8 | 3 |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 1.16 | 1.14 | 0.54 | 2.32 | 0.38 | 1.87 | 1.53 | 67% | 0.52 | 0.27 | – | 69 | 114 | 151 |
| `gather-each-low@money` | 1.28 | 1.24 | 0.86 | 1.87 | 0.23 | 1.73 | 2.65 | 82% | 0.54 | 0.29 | 90% | 60 | 83 | 87 |
| `together@money` | 1.10 | 0.98 | 0.46 | 1.94 | 0.45 | 1.90 | 1.88 | 83% | 0.49 | 0.27 | 77% | 64 | 111 | 119 |

## Exploring and answering, per group

| Arm | Rounds | Reasoning, all | exploring | answering | Ratio exploring | Ratio answering | Visible output | ¢ exploring | ¢ answering |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 2.4 | 13,287 | 5,200 | 8,087 | – | – | 2,682 | 0.51 | 0.64 |
| `gather-each-low@money` | 3.8 | 12,198 | 5,254 | 6,944 | 1.01 (0.76–1.39) | 0.86 (0.73–1.02) | 3,611 | 0.58 | 0.70 |
| `together@money` | 3.6 | 12,299 | 6,481 | 5,818 | 1.25 (0.92–1.66) | 0.72 (0.54–0.92) | 3,126 | 0.63 | 0.47 |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | tokens 41, the model was done 7 | – | 8/210 | 2 | 26 | 4 | 5 | 0 | 0 | 0 |
| `gather-each-low@money` | tokens 27, the model was done 20, stalled 1 | answered 200, refused 3, explored on 2 | 0/210 | 0 | 25 | 0 | 6 | 0 | 0 | 0 |
| `together@money` | the model was done 40, tokens 7, stalled 1 | – | 13/210 | 3 | 23 | 3 | 2 | 0 | 0 | 0 |
