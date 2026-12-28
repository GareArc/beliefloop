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

## Allowance and use, per group

An allowance refuses a call once it is used up. A call that has started is never stopped by it, so a run can go beyond it: it is a soft admission budget and no ceiling. Units: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Allowance | Call limit | Calls, mean | max | Used, mean | median | P95 | max | Runs beyond it | beyond, mean of these | max | all together | Calls refused | Runs with unknown usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 115,000 price | 24 | 6.0 | 8 | 112,880 | 114,714 | 141,308 | 158,391 | 12/24 | 17,348 | 43,391 | 208,170 | 3 | 2 |
| `gather-each-low@money` | 115,000 price | 24 | 9.2 | 11 | 86,783 | 90,212 | 104,753 | 106,619 | 0/24 | 0 | 0 | 0 | 1 | 0 |
| `gather-low@money` | 115,000 price | 24 | 7.0 | 11 | 108,819 | 107,790 | 151,812 | 172,442 | 7/24 | 20,831 | 57,442 | 145,815 | 2 | 0 |
| `together@product` | 60,000 raw | 10 | 4.5 | 6 | 60,174 | 60,683 | 71,071 | 77,061 | 13/24 | 5,997 | 17,061 | 77,957 | 1 | 0 |
| `together@wide` | 400,000 raw | 24 | 6.6 | 9 | 112,857 | 115,585 | 179,450 | 190,162 | 0/24 | 0 | 0 | 0 | 0 | 5 |
| `together@wide+scaled` | 400,000 raw | 24 | 6.8 | 9 | 112,064 | 118,660 | 141,492 | 154,865 | 0/24 | 0 | 0 | 0 | 0 | 6 |

### The same in cents, where the allowance counts by price

| Arm | Allowance | Spent, mean | median | P95 | max | Runs beyond it | beyond, mean of these | max | all together | share of all that was spent |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 1.725 | 1.693 | 1.721 | 2.120 | 2.376 | 12/24 (50%) | 0.260 | 0.651 | 3.12 | 7.7% |
| `gather-each-low@money` | 1.725 | 1.302 | 1.353 | 1.571 | 1.599 | 0/24 (0%) | 0.000 | 0.000 | 0.00 | 0.0% |
| `gather-low@money` | 1.725 | 1.632 | 1.617 | 2.277 | 2.587 | 7/24 (29%) | 0.312 | 0.862 | 2.19 | 5.6% |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 1.69 | 1.72 | 0.66 | 2.38 | 0.42 | 2.12 | 2.43 | 77% | 0.92 | 0.43 | – | 118 | 160 | 180 |
| `gather-each-low@money` | 1.30 | 1.35 | 1.02 | 1.60 | 0.18 | 1.57 | 2.46 | 82% | 0.59 | 0.28 | 54% | 70 | 92 | 93 |
| `gather-low@money` | 1.63 | 1.62 | 1.18 | 2.59 | 0.34 | 2.28 | 2.62 | 77% | 0.78 | 0.37 | 72% | 99 | 137 | 138 |
| `together@product` | 1.53 | 1.53 | 1.09 | 2.36 | 0.30 | 1.90 | 1.90 | 66% | 0.88 | 0.35 | 38% | 106 | 130 | 161 |
| `together@wide` | 1.61 | 1.61 | 0.74 | 2.69 | 0.53 | 2.58 | 2.76 | 87% | 0.88 | 0.44 | 81% | 116 | 180 | 180 |
| `together@wide+scaled` | 1.78 | 1.80 | 0.94 | 2.60 | 0.54 | 2.44 | 2.86 | 86% | 1.02 | 0.52 | 93% | 131 | 180 | 180 |

## By phase, per group

What a call was for, whether or not it succeeded. *Either* had tools and could have explored or answered, and failed before it showed which. The parts of every run add up to its whole.

| Arm | Rounds | Reasoning, all | planning | exploration | final answer | repair | exploration or answer | unknown | Visible output |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 3.7 | 20,580 | 1,333 | 7,355 | 10,849 | 1,042 | 0 | 0 | 3,603 |
| `gather-each-low@money` | 3.5 | 13,634 | 1,286 | 5,207 | 7,116 | 24 | 0 | 0 | 3,471 |
| `gather-low@money` | 4.8 | 17,857 | 1,288 | 10,093 | 6,475 | 0 | 0 | 0 | 4,093 |
| `together@product` | 2.5 | 19,324 | 1,211 | 3,148 | 14,298 | 668 | 0 | 0 | 2,920 |
| `together@wide` | 3.5 | 19,887 | 1,250 | 10,817 | 5,788 | 281 | 1,750 | 0 | 3,738 |
| `together@wide+scaled` | 3.3 | 22,678 | 1,360 | 10,430 | 7,032 | 273 | 3,583 | 0 | 3,536 |

| Arm | ¢, all | planning | exploration | final answer | repair | exploration or answer | unknown | Ratio of reasoning, exploration | answer and repair |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 1.69 | 0.11 | 0.69 | 0.82 | 0.07 | 0.00 | 0.00 | – | – |
| `gather-each-low@money` | 1.30 | 0.11 | 0.54 | 0.65 | 0.00 | 0.00 | 0.00 | 0.71 (0.55–0.89) | 0.60 (0.52–0.70) |
| `gather-low@money` | 1.63 | 0.11 | 0.91 | 0.62 | 0.00 | 0.00 | 0.00 | 1.37 (1.08–1.76) | 0.54 (0.47–0.64) |
| `together@product` | 1.53 | 0.11 | 0.34 | 1.04 | 0.05 | 0.00 | 0.00 | 0.43 (0.29–0.60) | 1.26 (1.09–1.45) |
| `together@wide` | 1.61 | 0.11 | 0.91 | 0.47 | 0.02 | 0.11 | 0.00 | 1.47 (1.19–1.77) | 0.51 (0.43–0.61) |
| `together@wide+scaled` | 1.78 | 0.11 | 0.88 | 0.54 | 0.03 | 0.22 | 0.00 | 1.42 (1.17–1.67) | 0.61 (0.43–0.82) |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | tokens 18, the model was done 5, failed: timeout 1 | – | 15/110 | 4 | 14 | 2 | 3 | 0 | 1 | 3 |
| `gather-each-low@money` | tokens 23, the model was done 1 | answered 109, refused 1 | 0/110 | 0 | 14 | 0 | 1 | 0 | 0 | 0 |
| `gather-low@money` | tokens 18, the model was done 5, time 1 | – | 5/110 | 1 | 12 | 0 | 0 | 0 | 0 | 0 |
| `together@product` | tokens 24 | – | 4/110 | 1 | 16 | 2 | 2 | 0 | 0 | 0 |
| `together@wide` | the model was done 15, failed: timeout 5, time 4 | – | 22/110 | 5 | 11 | 2 | 3 | 0 | 5 | 6 |
| `together@wide+scaled` | the model was done 11, failed: timeout 6, time 6, context 1 | – | 28/110 | 6 | 9 | 4 | 6 | 0 | 6 | 6 |

## Failed calls

Where a call failed, not why. An answer to all Seeds is joint. A call that a budget refused never started and is not in here.

| Arm | The call was for | It ended as | Calls | without usage | Longest, seconds | Runs | Runs that lost Seeds |
|---|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | joint answer | truncated | 2 | 0 | 103 | 2 | 2 |
| `together@money` | joint answer | provider failure | 2 | 2 | 65 | 2 | 1 |
| `together@money` | exploration | invalid output | 1 | 0 | 11 | 1 | 0 |
| `together@money` | joint answer | timeout | 1 | 1 | 64 | 1 | 1 |
| `together@product` | joint answer | truncated | 2 | 0 | 103 | 2 | 1 |
| `together@wide` | exploration or answer | truncated | 2 | 0 | 91 | 2 | 2 |
| `together@wide` | joint answer | timeout | 2 | 2 | 69 | 2 | 2 |
| `together@wide` | repair | timeout | 2 | 2 | 64 | 2 | 2 |
| `together@wide` | exploration or answer | provider failure | 1 | 1 | 37 | 1 | 1 |
| `together@wide` | exploration or answer | timeout | 1 | 1 | 74 | 1 | 1 |
| `together@wide+scaled` | exploration or answer | truncated | 4 | 0 | 96 | 4 | 4 |
| `together@wide+scaled` | repair | timeout | 4 | 4 | 61 | 4 | 4 |
| `together@wide+scaled` | joint answer | timeout | 2 | 2 | 114 | 2 | 2 |

## Lost Seeds by the failures of their run

Each run with a loss once, with all its failures in the order in which the calls started. "a call was refused" stands last, because the record does not say when.

| Arm | Failures of the run | Runs | Lost Seeds |
|---|---:|---:|---:|
| `together@money` | joint answer: truncated, then a call was refused | 2 | 9/9 |
| `together@money` | joint answer: provider failure, then joint answer: timeout | 1 | 5/5 |
| `together@money` | a call was refused | 1 | 1/4 |
| `gather-low@money` | a call was refused | 1 | 5/5 |
| `together@product` | joint answer: truncated, then a call was refused | 1 | 4/4 |
| `together@wide` | exploration or answer: truncated, then repair: timeout | 2 | 9/9 |
| `together@wide` | joint answer: timeout | 2 | 9/9 |
| `together@wide` | exploration or answer: provider failure, then exploration or answer: timeout | 1 | 4/4 |
| `together@wide+scaled` | exploration or answer: truncated, then repair: timeout | 4 | 19/19 |
| `together@wide+scaled` | joint answer: timeout | 2 | 9/9 |
