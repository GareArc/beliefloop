# confirmation

Written by scripts/experiment-separation-report.ts. Reference: `together@money`. Code: e0d2faa. One run is one group of Seeds. Cost is the list price off-peak. Ratios have 95% bootstrap intervals over whole cases.

## Outcomes

| Arm | Runs | Pass | Partial | Fail | Reader | Ask | None | Uncertain | Missed questions | Needless questions | By scenario | By family | Net gain | without the best family | Scenarios better, worse |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 48 | 109/116 | 3 | 4 | 0 | 47/52 | 38/40 | 24/24 | 4/52 | 0/40 | 93% | 95% | – | – | – |
| `gather-each-low@money` | 48 | 113/116 | 1 | 2 | 0 | 51/52 | 38/40 | 24/24 | 1/52 | 1/40 | 97% | 98% | 4 | 2 | 3, 0 |
| `together@product` | 48 | 106/116 | 6 | 4 | 0 | 45/52 | 37/40 | 24/24 | 3/52 | 0/40 | 90% | 91% | -3 | -5 | 3, 4 |

## How far the required evidence got

| Arm | Required | Returned | Opened | by the model | For its Seed | Presented | Cited | All of it opened | Pass of these | Middle record opened | End opened after it | Paths found |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 178 | 177 | 177 | 15 | 177 | 177 | 169 | 87/88 | 81/87 | 38/38 | 37/38 | 38/40 |
| `gather-each-low@money` | 178 | 178 | 177 | 12 | 177 | 177 | 175 | 87/88 | 85/87 | 38/38 | 37/38 | 39/40 |
| `together@product` | 178 | 175 | 173 | 15 | 172 | 173 | 164 | 84/88 | 78/84 | 37/38 | 34/37 | 34/40 |

## Allowance and use, per group

An allowance refuses a call once it is used up. A call that has started is never stopped by it, so a run can go beyond it: it is a soft admission budget and no ceiling. Units: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Allowance | Call limit | Calls, mean | max | Used, mean | median | P95 | max | Runs beyond it | beyond, mean of these | max | all together | Calls refused | Runs with unknown usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 115,000 price | 24 | 5.6 | 11 | 73,639 | 65,154 | 126,425 | 129,427 | 8/48 | 8,032 | 14,427 | 64,254 | 3 | 0 |
| `gather-each-low@money` | 115,000 price | 24 | 9.6 | 12 | 85,496 | 82,735 | 115,040 | 124,869 | 3/48 | 5,427 | 9,869 | 16,280 | 3 | 0 |
| `together@product` | 60,000 raw | 10 | 4.5 | 6 | 54,078 | 54,289 | 73,349 | 76,056 | 15/48 | 5,177 | 16,056 | 77,662 | 2 | 0 |

### The same in cents, where the allowance counts by price

| Arm | Allowance | Spent, mean | median | P95 | max | Runs beyond it | beyond, mean of these | max | all together | share of all that was spent |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 1.725 | 1.105 | 0.977 | 1.896 | 1.941 | 8/48 (17%) | 0.120 | 0.216 | 0.96 | 1.8% |
| `gather-each-low@money` | 1.725 | 1.282 | 1.241 | 1.726 | 1.873 | 3/48 (6%) | 0.081 | 0.148 | 0.24 | 0.4% |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 1.10 | 0.98 | 0.46 | 1.94 | 0.45 | 1.90 | 1.88 | 83% | 0.49 | 0.27 | – | 64 | 111 | 119 |
| `gather-each-low@money` | 1.28 | 1.24 | 0.86 | 1.87 | 0.23 | 1.73 | 2.65 | 82% | 0.54 | 0.29 | 93% | 60 | 83 | 87 |
| `together@product` | 1.16 | 1.14 | 0.54 | 2.32 | 0.38 | 1.87 | 1.53 | 67% | 0.52 | 0.27 | 76% | 69 | 114 | 151 |

## By phase, per group

What a call was for, whether or not it succeeded. *Either* had tools and could have explored or answered, and failed before it showed which. The parts of every run add up to its whole.

| Arm | Rounds | Reasoning, all | planning | exploration | final answer | repair | exploration or answer | unknown | Visible output |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 3.6 | 12,299 | 1,201 | 4,024 | 6,501 | 114 | 458 | 0 | 3,126 |
| `gather-each-low@money` | 3.8 | 12,198 | 1,267 | 5,624 | 5,140 | 167 | 0 | 0 | 3,611 |
| `together@product` | 2.4 | 13,287 | 1,232 | 2,319 | 9,104 | 632 | 0 | 0 | 2,682 |

| Arm | ¢, all | planning | exploration | final answer | repair | exploration or answer | unknown | Ratio of reasoning, exploration | answer and repair |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | 1.10 | 0.11 | 0.44 | 0.51 | 0.01 | 0.03 | 0.00 | – | – |
| `gather-each-low@money` | 1.28 | 0.11 | 0.59 | 0.55 | 0.02 | 0.00 | 0.00 | 1.40 (1.09–1.78) | 0.80 (0.65–1.02) |
| `together@product` | 1.16 | 0.11 | 0.29 | 0.70 | 0.05 | 0.00 | 0.00 | 0.58 (0.46–0.73) | 1.47 (1.21–1.83) |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | the model was done 40, tokens 7, stalled 1 | – | 13/210 | 3 | 23 | 3 | 2 | 0 | 0 | 0 |
| `gather-each-low@money` | tokens 27, the model was done 20, stalled 1 | answered 200, refused 3, explored on 2 | 0/210 | 0 | 25 | 0 | 6 | 0 | 0 | 0 |
| `together@product` | tokens 41, the model was done 7 | – | 8/210 | 2 | 26 | 4 | 5 | 0 | 0 | 0 |

## Failed calls

Where a call failed, not why. An answer to all Seeds is joint. A call that a budget refused never started and is not in here.

| Arm | The call was for | It ended as | Calls | without usage | Longest, seconds | Runs | Runs that lost Seeds |
|---|---:|---:|---:|---:|---:|---:|---:|
| `together@money` | joint answer | truncated | 2 | 0 | 73 | 2 | 2 |
| `together@money` | exploration or answer | truncated | 1 | 0 | 85 | 1 | 1 |
| `gather-each-low@money` | exploration | invalid output | 1 | 0 | 25 | 1 | 0 |
| `together@product` | joint answer | truncated | 4 | 0 | 89 | 4 | 2 |
| `together@product` | exploration | invalid output | 1 | 0 | 9 | 1 | 0 |

## Lost Seeds by the failures of their run

Each run with a loss once, with all its failures in the order in which the calls started. "a call was refused" stands last, because the record does not say when.

| Arm | Failures of the run | Runs | Lost Seeds |
|---|---:|---:|---:|
| `together@money` | joint answer: truncated, then a call was refused | 2 | 8/8 |
| `together@money` | exploration or answer: truncated, then a call was refused | 1 | 5/5 |
| `together@product` | joint answer: truncated, then a call was refused | 2 | 8/8 |
