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

## Allowance and use, per group

An allowance refuses a call once it is used up. A call that has started is never stopped by it, so a run can go beyond it: it is a soft admission budget and no ceiling. Units: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Allowance | Call limit | Calls, mean | max | Used, mean | median | P95 | max | Runs beyond it | beyond, mean of these | max | all together | Calls refused | Runs with unknown usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 60,000 raw | 10 | 4.4 | 6 | 57,786 | 60,683 | 71,071 | 77,061 | 13/24 | 5,997 | 17,061 | 77,957 | 1 | 1 |
| `gather-each-low@money` | 115,000 price | 24 | 8.8 | 11 | 81,122 | 86,407 | 103,173 | 106,619 | 0/24 | 0 | 0 | 0 | 1 | 2 |
| `gather-low@money` | 115,000 price | 24 | 6.5 | 11 | 100,112 | 104,662 | 151,812 | 172,442 | 6/24 | 23,886 | 57,442 | 143,315 | 2 | 2 |
| `together@money` | 115,000 price | 24 | 5.8 | 8 | 109,203 | 116,231 | 141,308 | 158,391 | 13/24 | 17,267 | 43,391 | 224,476 | 3 | 3 |
| `together@wide` | 400,000 raw | 24 | 6.6 | 9 | 112,506 | 110,674 | 179,450 | 190,162 | 0/24 | 0 | 0 | 0 | 0 | 6 |
| `together@wide+scaled` | 400,000 raw | 24 | 5.9 | 9 | 93,499 | 107,829 | 136,955 | 154,865 | 0/24 | 0 | 0 | 0 | 0 | 10 |

### The same in cents, where the allowance counts by price

| Arm | Allowance | Spent, mean | median | P95 | max | Runs beyond it | beyond, mean of these | max | all together | share of all that was spent |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `gather-each-low@money` | 1.725 | 1.217 | 1.296 | 1.548 | 1.599 | 0/24 (0%) | 0.000 | 0.000 | 0.00 | 0.0% |
| `gather-low@money` | 1.725 | 1.502 | 1.570 | 2.277 | 2.587 | 6/24 (25%) | 0.358 | 0.862 | 2.15 | 6.0% |
| `together@money` | 1.725 | 1.638 | 1.743 | 2.120 | 2.376 | 13/24 (54%) | 0.259 | 0.651 | 3.37 | 8.6% |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 1.46 | 1.50 | 0.00 | 2.36 | 0.43 | 1.90 | 1.82 | 67% | 0.88 | 0.35 | – | 101 | 130 | 161 |
| `gather-each-low@money` | 1.22 | 1.30 | 0.00 | 1.60 | 0.33 | 1.55 | 2.31 | 82% | 0.58 | 0.29 | 64% | 66 | 93 | 94 |
| `gather-low@money` | 1.50 | 1.57 | 0.00 | 2.59 | 0.57 | 2.28 | 2.39 | 77% | 0.84 | 0.38 | 81% | 94 | 137 | 138 |
| `together@money` | 1.64 | 1.74 | 0.00 | 2.38 | 0.54 | 2.12 | 2.33 | 77% | 0.98 | 0.44 | 96% | 116 | 160 | 180 |
| `together@wide` | 1.64 | 1.61 | 0.74 | 2.69 | 0.53 | 2.58 | 2.77 | 87% | 0.94 | 0.47 | – | 123 | 180 | 180 |
| `together@wide+scaled` | 1.58 | 1.77 | 0.00 | 2.60 | 0.85 | 2.44 | 2.45 | 85% | 1.31 | 0.59 | 96% | 120 | 180 | 180 |

## By phase, per group

What a call was for, whether or not it succeeded. *Either* had tools and could have explored or answered, and failed before it showed which. The parts of every run add up to its whole.

| Arm | Rounds | Reasoning, all | planning | exploration | final answer | repair | exploration or answer | unknown | Visible output |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 2.4 | 18,426 | 1,122 | 2,894 | 13,742 | 668 | 0 | 0 | 2,777 |
| `gather-each-low@money` | 3.3 | 12,605 | 1,225 | 4,903 | 6,452 | 24 | 0 | 0 | 3,256 |
| `gather-low@money` | 4.4 | 16,580 | 1,232 | 9,404 | 5,944 | 0 | 0 | 0 | 3,677 |
| `together@money` | 3.5 | 20,066 | 1,286 | 7,104 | 10,635 | 1,042 | 0 | 0 | 3,416 |
| `together@wide` | 3.5 | 20,386 | 1,208 | 11,596 | 5,832 | 0 | 1,750 | 0 | 3,627 |
| `together@wide+scaled` | 2.6 | 20,496 | 1,157 | 9,302 | 6,333 | 120 | 3,583 | 0 | 2,837 |

| Arm | ¢, all | planning | exploration | final answer | repair | exploration or answer | unknown | Ratio of reasoning, exploration | answer and repair |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 1.46 | 0.10 | 0.32 | 1.00 | 0.05 | 0.00 | 0.00 | – | – |
| `gather-each-low@money` | 1.22 | 0.10 | 0.51 | 0.60 | 0.00 | 0.00 | 0.00 | 1.69 (1.24–2.50) | 0.45 (0.38–0.54) |
| `gather-low@money` | 1.50 | 0.11 | 0.84 | 0.56 | 0.00 | 0.00 | 0.00 | 3.25 (2.41–4.46) | 0.41 (0.32–0.50) |
| `together@money` | 1.64 | 0.11 | 0.66 | 0.80 | 0.07 | 0.00 | 0.00 | 2.45 (1.63–3.80) | 0.81 (0.69–0.94) |
| `together@wide` | 1.64 | 0.11 | 0.96 | 0.47 | 0.00 | 0.11 | 0.00 | 4.01 (2.63–6.11) | 0.40 (0.30–0.52) |
| `together@wide+scaled` | 1.58 | 0.10 | 0.77 | 0.48 | 0.01 | 0.22 | 0.00 | 3.21 (2.04–5.26) | 0.45 (0.27–0.63) |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | tokens 23, failed: unavailable 1 | – | 9/110 | 2 | 15 | 2 | 2 | 0 | 0 | 1 |
| `gather-each-low@money` | tokens 21, failed: unavailable 2, the model was done 1 | answered 101, refused 1 | 9/110 | 2 | 14 | 0 | 1 | 0 | 0 | 4 |
| `gather-low@money` | tokens 16, the model was done 5, failed: unavailable 2, time 1 | – | 15/110 | 3 | 12 | 0 | 0 | 0 | 0 | 2 |
| `together@money` | tokens 17, the model was done 5, failed: timeout 1, failed: unavailable 1 | – | 20/110 | 5 | 12 | 2 | 3 | 0 | 1 | 4 |
| `together@wide` | the model was done 13, failed: timeout 6, time 5 | – | 27/110 | 6 | 10 | 2 | 2 | 0 | 6 | 7 |
| `together@wide+scaled` | time 7, failed: timeout 6, the model was done 6, failed: unavailable 4, context 1 | – | 46/110 | 10 | 7 | 4 | 5 | 0 | 6 | 10 |

## Failed calls

Where a call failed, not why. An answer to all Seeds is joint. A call that a budget refused never started and is not in here.

| Arm | The call was for | It ended as | Calls | without usage | Longest, seconds | Runs | Runs that lost Seeds |
|---|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | joint answer | truncated | 2 | 0 | 103 | 2 | 1 |
| `together@product` | planning | provider failure | 1 | 1 | 0 | 1 | 1 |
| `gather-each-low@money` | answer to one Seed | unfinished | 2 | 2 | 0 | 1 | 1 |
| `gather-each-low@money` | answer to one Seed | provider failure | 1 | 1 | 0 | 1 | 1 |
| `gather-each-low@money` | planning | provider failure | 1 | 1 | 0 | 1 | 1 |
| `gather-low@money` | planning | provider failure | 2 | 2 | 0 | 2 | 2 |
| `together@money` | joint answer | truncated | 2 | 0 | 103 | 2 | 2 |
| `together@money` | joint answer | provider failure | 2 | 2 | 65 | 2 | 1 |
| `together@money` | exploration | invalid output | 1 | 0 | 11 | 1 | 0 |
| `together@money` | joint answer | timeout | 1 | 1 | 64 | 1 | 1 |
| `together@money` | planning | provider failure | 1 | 1 | 0 | 1 | 1 |
| `together@wide` | joint answer | timeout | 3 | 3 | 69 | 3 | 3 |
| `together@wide` | exploration or answer | truncated | 2 | 0 | 91 | 2 | 2 |
| `together@wide` | repair | timeout | 2 | 2 | 64 | 2 | 2 |
| `together@wide` | exploration or answer | provider failure | 1 | 1 | 37 | 1 | 1 |
| `together@wide` | exploration or answer | timeout | 1 | 1 | 74 | 1 | 1 |
| `together@wide+scaled` | exploration or answer | truncated | 4 | 0 | 96 | 4 | 4 |
| `together@wide+scaled` | repair | timeout | 4 | 4 | 61 | 4 | 4 |
| `together@wide+scaled` | planning | provider failure | 3 | 3 | 0 | 3 | 3 |
| `together@wide+scaled` | joint answer | timeout | 2 | 2 | 114 | 2 | 2 |
| `together@wide+scaled` | exploration or answer | provider failure | 1 | 1 | 0 | 1 | 1 |

## Lost Seeds by the failures of their run

Each run with a loss once, with all its failures in the order in which the calls started. "a call was refused" stands last, because the record does not say when.

| Arm | Failures of the run | Runs | Lost Seeds |
|---|---:|---:|---:|
| `together@product` | planning: provider failure | 1 | 5/5 |
| `together@product` | joint answer: truncated, then a call was refused | 1 | 4/4 |
| `gather-each-low@money` | answer to one Seed: unfinished, then answer to one Seed: unfinished, then answer to one Seed: provider failure | 1 | 5/5 |
| `gather-each-low@money` | planning: provider failure | 1 | 4/4 |
| `gather-low@money` | planning: provider failure | 2 | 10/10 |
| `gather-low@money` | a call was refused | 1 | 5/5 |
| `together@money` | joint answer: truncated, then a call was refused | 2 | 9/9 |
| `together@money` | joint answer: provider failure, then joint answer: timeout | 1 | 5/5 |
| `together@money` | planning: provider failure | 1 | 5/5 |
| `together@money` | a call was refused | 1 | 1/4 |
| `together@wide` | joint answer: timeout | 3 | 14/14 |
| `together@wide` | exploration or answer: truncated, then repair: timeout | 2 | 9/9 |
| `together@wide` | exploration or answer: provider failure, then exploration or answer: timeout | 1 | 4/4 |
| `together@wide+scaled` | exploration or answer: truncated, then repair: timeout | 4 | 19/19 |
| `together@wide+scaled` | planning: provider failure | 3 | 14/14 |
| `together@wide+scaled` | joint answer: timeout | 2 | 9/9 |
| `together@wide+scaled` | exploration or answer: provider failure | 1 | 4/4 |
