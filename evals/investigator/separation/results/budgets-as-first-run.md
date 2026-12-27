# budgets

Written by scripts/experiment-separation-report.ts. Reference: `together@product`. Code: 9ea9160. One run is one group of Seeds. Cost is the list price off-peak. Ratios have 95% bootstrap intervals over whole cases.

## Outcomes

| Arm | Runs | Pass | Partial | Fail | Reader | Ask | None | Uncertain | Missed questions | Needless questions | By scenario | By family | Net gain | without the best family | Scenarios better, worse |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 24 | 40/64 | 7 | 17 | 0 | 11/30 | 18/22 | 11/12 | 13/30 | 2/22 | 62% | 62% | – | – | – |
| `gather-each-low@money` | 24 | 50/64 | 5 | 9 | 0 | 19/30 | 20/22 | 11/12 | 6/30 | 1/22 | 77% | 77% | 10 | 7 | 6, 1 |
| `gather-low@money` | 24 | 43/64 | 7 | 14 | 0 | 16/30 | 17/22 | 10/12 | 9/30 | 1/22 | 70% | 70% | 3 | 0 | 5, 2 |
| `together@money` | 24 | 40/64 | 6 | 18 | 0 | 15/30 | 15/22 | 10/12 | 11/30 | 3/22 | 63% | 63% | 0 | -2 | 3, 3 |
| `together@wide` | 24 | 42/64 | 6 | 16 | 0 | 17/30 | 16/22 | 9/12 | 7/30 | 1/22 | 64% | 64% | 2 | 0 | 4, 3 |
| `together@wide+scaled` | 24 | 29/64 | 3 | 32 | 0 | 12/30 | 12/22 | 5/12 | 15/30 | 1/22 | 45% | 45% | -11 | -12 | 4, 5 |

## How far the required evidence got

| Arm | Required | Returned | Opened | by the model | For its Seed | Presented | Cited | All of it opened | Pass of these | Middle record opened | End opened after it | Paths found |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 82 | 67 | 60 | 1 | 56 | 58 | 48 | 30/48 | 25/30 | 18/26 | 10/18 | 8/26 |
| `gather-each-low@money` | 82 | 73 | 68 | 2 | 67 | 68 | 62 | 38/48 | 35/38 | 23/26 | 17/23 | 15/26 |
| `gather-low@money` | 82 | 73 | 68 | 6 | 67 | 67 | 58 | 37/48 | 29/37 | 22/26 | 17/22 | 14/26 |
| `together@money` | 82 | 77 | 72 | 7 | 68 | 71 | 55 | 40/48 | 27/40 | 23/26 | 19/23 | 12/26 |
| `together@wide` | 82 | 74 | 72 | 5 | 70 | 72 | 57 | 40/48 | 30/40 | 24/26 | 18/24 | 13/26 |
| `together@wide+scaled` | 82 | 71 | 66 | 6 | 63 | 63 | 41 | 35/48 | 23/35 | 22/26 | 16/22 | 9/26 |

## Allowed and used, per group

Units of the token limit: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Token limit | Call limit | Calls, mean | max | Raw, mean | max | Adjusted, mean | Price units, mean | max | Runs over the token limit | Calls refused |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 60,000 raw | 10 | 4.4 | 6 | 57,786 | 77,061 | 33,936 | 97,546 | 157,468 | 13 | 1 |
| `gather-each-low@money` | 115,000 price | 24 | 8.8 | 11 | 106,514 | 163,690 | 33,539 | 81,122 | 106,619 | 0 | 1 |
| `gather-low@money` | 115,000 price | 24 | 6.5 | 11 | 98,747 | 158,317 | 39,341 | 100,112 | 172,442 | 6 | 2 |
| `together@money` | 115,000 price | 24 | 5.8 | 8 | 85,209 | 131,235 | 38,754 | 109,203 | 158,391 | 13 | 3 |
| `together@wide` | 400,000 raw | 24 | 6.6 | 9 | 112,506 | 190,162 | 37,278 | 109,317 | 179,180 | 0 | 0 |
| `together@wide+scaled` | 400,000 raw | 24 | 5.9 | 9 | 93,499 | 154,865 | 35,259 | 105,256 | 173,246 | 0 | 0 |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 1.46 | 1.50 | 0.00 | 2.36 | 0.43 | 1.90 | 1.82 | 67% | 0.88 | 0.35 | – | 101 | 130 | 161 |
| `gather-each-low@money` | 1.22 | 1.30 | 0.00 | 1.60 | 0.33 | 1.55 | 2.31 | 82% | 0.58 | 0.29 | 64% | 66 | 93 | 94 |
| `gather-low@money` | 1.50 | 1.57 | 0.00 | 2.59 | 0.57 | 2.28 | 2.39 | 77% | 0.84 | 0.38 | 81% | 94 | 137 | 138 |
| `together@money` | 1.64 | 1.74 | 0.00 | 2.38 | 0.54 | 2.12 | 2.33 | 77% | 0.98 | 0.44 | 96% | 116 | 160 | 180 |
| `together@wide` | 1.64 | 1.61 | 0.74 | 2.69 | 0.53 | 2.58 | 2.77 | 87% | 0.94 | 0.47 | – | 123 | 180 | 180 |
| `together@wide+scaled` | 1.58 | 1.77 | 0.00 | 2.60 | 0.85 | 2.44 | 2.45 | 85% | 1.31 | 0.59 | 96% | 120 | 180 | 180 |

## Exploring and answering, per group

| Arm | Rounds | Reasoning, all | exploring | answering | Ratio exploring | Ratio answering | Visible output | ¢ exploring | ¢ answering |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 2.4 | 18,426 | 5,702 | 12,724 | – | – | 2,777 | 0.53 | 0.93 |
| `gather-each-low@money` | 3.3 | 12,605 | 5,980 | 6,625 | 1.05 (0.74–1.55) | 0.52 (0.43–0.62) | 3,256 | 0.60 | 0.62 |
| `gather-low@money` | 4.4 | 16,580 | 8,717 | 7,864 | 1.53 (0.94–2.52) | 0.62 (0.52–0.76) | 3,677 | 0.80 | 0.70 |
| `together@money` | 3.5 | 20,066 | 10,097 | 9,970 | 1.77 (1.14–2.88) | 0.78 (0.56–1.04) | 3,416 | 0.88 | 0.75 |
| `together@wide` | 3.5 | 20,386 | 14,554 | 5,832 | 2.55 (1.78–3.94) | 0.46 (0.34–0.57) | 3,627 | 1.17 | 0.47 |
| `together@wide+scaled` | 2.6 | 20,496 | 14,043 | 6,453 | 2.46 (1.87–3.45) | 0.51 (0.32–0.71) | 2,837 | 1.09 | 0.49 |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | tokens 23, failed: unavailable 1 | – | 9/110 | 2 | 15 | 2 | 2 | 0 | 0 | 1 |
| `gather-each-low@money` | tokens 21, failed: unavailable 2, the model was done 1 | answered 101, refused 1 | 9/110 | 2 | 14 | 0 | 1 | 0 | 0 | 4 |
| `gather-low@money` | tokens 16, the model was done 5, failed: unavailable 2, time 1 | – | 15/110 | 3 | 12 | 0 | 0 | 0 | 0 | 2 |
| `together@money` | tokens 17, the model was done 5, failed: timeout 1, failed: unavailable 1 | – | 20/110 | 5 | 12 | 2 | 3 | 0 | 1 | 4 |
| `together@wide` | the model was done 13, failed: timeout 6, time 5 | – | 27/110 | 6 | 10 | 2 | 0 | 0 | 6 | 7 |
| `together@wide+scaled` | time 7, failed: timeout 6, the model was done 6, failed: unavailable 4, context 1 | – | 46/110 | 10 | 7 | 4 | 1 | 0 | 6 | 10 |
