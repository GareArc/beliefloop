# separation

Written by scripts/experiment-separation-report.ts. Reference: `together@product`. Code: 74b9bd2. One run is one group of Seeds. Cost is the list price off-peak. Ratios have 95% bootstrap intervals over whole cases.

## Outcomes

| Arm | Runs | Pass | Partial | Fail | Reader | Ask | None | Uncertain | Missed questions | Needless questions | By scenario | By family | Net gain | without the best family | Scenarios better, worse |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 8 | 18/22 | 0 | 4 | 0 | 7/10 | 6/7 | 5/5 | 3/10 | 1/7 | 79% | 79% | – | – | – |
| `gather-each-low@adjusted` | 6 | 13/18 | 1 | 4 | 0 | 6/8 | 4/5 | 3/5 | 1/8 | 0/5 | 74% | 74% | – | – | – |
| `gather-each-low@product` | 9 | 13/24 | 1 | 10 | 0 | 4/11 | 4/8 | 5/5 | 6/11 | 4/8 | 52% | 52% | – | – | – |
| `gather-each@product` | 8 | 11/21 | 3 | 7 | 0 | 2/10 | 5/7 | 4/4 | 5/10 | 1/7 | 49% | 49% | – | – | – |
| `gather-low@product` | 8 | 13/22 | 3 | 6 | 0 | 3/10 | 5/7 | 5/5 | 4/10 | 1/7 | 52% | 52% | – | – | – |
| `gather@product` | 8 | 17/23 | 2 | 4 | 0 | 5/10 | 6/7 | 6/6 | 4/10 | 0/7 | 73% | 73% | – | – | – |
| `shared-each-low` | 9 | 19/23 | 2 | 2 | 0 | 7/10 | 7/8 | 5/5 | 1/10 | 1/8 | 81% | 81% | – | – | – |

## How far the required evidence got

| Arm | Required | Returned | Opened | by the model | For its Seed | Presented | Cited | All of it opened | Pass of these | Middle record opened | End opened after it | Paths found |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 27 | 23 | 24 | 1 | 23 | 24 | 19 | 13/16 | 12/13 | 7/8 | 6/7 | 5/8 |
| `gather-each-low@adjusted` | 19 | 18 | 17 | 2 | 17 | 17 | 15 | 10/12 | 9/10 | 6/6 | 4/6 | 4/6 |
| `gather-each-low@product` | 30 | 24 | 20 | 2 | 17 | 20 | 14 | 8/17 | 6/8 | 6/10 | 3/6 | 3/10 |
| `gather-each@product` | 27 | 20 | 15 | 0 | 13 | 15 | 11 | 7/16 | 6/7 | 5/9 | 1/5 | 1/9 |
| `gather-low@product` | 27 | 18 | 16 | 0 | 15 | 16 | 13 | 8/17 | 8/8 | 5/8 | 1/5 | 1/8 |
| `gather@product` | 27 | 23 | 21 | 1 | 19 | 21 | 17 | 11/16 | 10/11 | 5/8 | 3/5 | 3/8 |
| `shared-each-low` | 30 | 29 | 29 | 4 | 27 | 29 | 26 | 15/16 | 12/15 | 10/10 | 9/10 | 7/10 |

## Allowance and use, per group

An allowance refuses a call once it is used up. A call that has started is never stopped by it, so a run can go beyond it: it is a soft admission budget and no ceiling. Units: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Allowance | Call limit | Calls, mean | max | Used, mean | median | P95 | max | Runs beyond it | beyond, mean of these | max | all together | Calls refused | Runs with unknown usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 60,000 raw | 10 | 4.3 | 5 | 57,432 | 54,180 | 71,073 | 71,073 | 3/8 | 9,863 | 11,073 | 29,589 | 0 | 0 |
| `gather-each-low@adjusted` | 60,000 adjusted | 10 | 8.3 | 10 | 32,175 | 35,560 | 43,407 | 43,407 | 0/6 | 0 | 0 | 0 | 0 | 1 |
| `gather-each-low@product` | 60,000 raw | 10 | 6.3 | 7 | 58,784 | 62,155 | 65,309 | 65,309 | 5/9 | 3,540 | 5,309 | 17,700 | 4 | 0 |
| `gather-each@product` | 60,000 raw | 10 | 6.6 | 8 | 62,633 | 61,597 | 71,181 | 71,181 | 6/8 | 4,377 | 11,181 | 26,259 | 4 | 1 |
| `gather-low@product` | 60,000 raw | 10 | 4.1 | 5 | 45,212 | 46,428 | 52,705 | 52,705 | 0/8 | 0 | 0 | 0 | 0 | 0 |
| `gather@product` | 60,000 raw | 10 | 4.1 | 5 | 53,310 | 48,722 | 73,776 | 73,776 | 2/8 | 7,970 | 13,776 | 15,940 | 1 | 0 |
| `shared-each-low` | as named | as named | 10.1 | 12 | – | – | – | – | – | – | – | – | – |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 1.53 | 1.49 | 1.00 | 2.59 | 0.50 | 2.59 | 1.85 | 61% | 0.68 | 0.34 | – | 104 | 171 | 171 |
| `gather-each-low@adjusted` | 1.18 | 1.24 | 0.34 | 1.71 | 0.48 | 1.71 | 2.06 | 79% | 0.55 | 0.31 | 48% | 89 | 180 | 180 |
| `gather-each-low@product` | 0.97 | 1.02 | 0.72 | 1.10 | 0.13 | 1.10 | 1.48 | 77% | 0.67 | 0.22 | 0% | 50 | 64 | 64 |
| `gather-each@product` | 1.21 | 1.26 | 0.90 | 1.42 | 0.17 | 1.42 | 1.72 | 77% | 0.88 | 0.28 | 29% | 73 | 131 | 131 |
| `gather-low@product` | 0.98 | 0.90 | 0.81 | 1.38 | 0.21 | 1.38 | 1.26 | 61% | 0.60 | 0.22 | 0% | 63 | 87 | 87 |
| `gather@product` | 1.47 | 1.32 | 1.06 | 2.16 | 0.39 | 2.16 | 1.76 | 63% | 0.69 | 0.37 | 51% | 108 | 157 | 157 |
| `shared-each-low` | 1.42 | 1.39 | 1.10 | 1.83 | 0.22 | 1.83 | 2.90 | 84% | 0.67 | 0.31 | 79% | 78 | 98 | 98 |

## By phase, per group

What a call was for, whether or not it succeeded. *Either* had tools and could have explored or answered, and failed before it showed which. The parts of every run add up to its whole.

| Arm | Rounds | Reasoning, all | planning | exploration | final answer | repair | exploration or answer | unknown | Visible output |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 2.1 | 18,716 | 1,441 | 2,990 | 12,751 | 1,534 | 0 | 0 | 3,189 |
| `gather-each-low@adjusted` | 2.5 | 12,260 | 1,564 | 3,065 | 6,765 | 866 | 0 | 0 | 3,317 |
| `gather-each-low@product` | 1.0 | 11,032 | 1,156 | 1,122 | 8,755 | 0 | 0 | 0 | 2,287 |
| `gather-each@product` | 1.0 | 14,969 | 1,221 | 636 | 12,373 | 741 | 0 | 0 | 2,363 |
| `gather-low@product` | 2.0 | 10,098 | 1,381 | 2,418 | 6,133 | 167 | 0 | 0 | 2,916 |
| `gather@product` | 2.0 | 18,813 | 1,254 | 2,113 | 14,834 | 613 | 0 | 0 | 2,598 |
| `shared-each-low` | 4.2 | 14,473 | 1,310 | 5,300 | 7,864 | 0 | 0 | 0 | 4,098 |

| Arm | ¢, all | planning | exploration | final answer | repair | exploration or answer | unknown | Ratio of reasoning, exploration | answer and repair |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 1.53 | 0.12 | 0.34 | 0.95 | 0.11 | 0.00 | 0.00 | – | – |
| `gather-each-low@adjusted` | 1.18 | 0.14 | 0.38 | 0.59 | 0.08 | 0.00 | 0.00 | 1.14 (0.68–1.74) | 0.55 (0.34–1.05) |
| `gather-each-low@product` | 0.97 | 0.11 | 0.16 | 0.70 | 0.00 | 0.00 | 0.00 | 0.35 (0.27–0.47) | 0.60 (0.41–1.03) |
| `gather-each@product` | 1.21 | 0.11 | 0.12 | 0.92 | 0.05 | 0.00 | 0.00 | 0.28 (0.16–0.43) | 1.16 (0.78–2.26) |
| `gather-low@product` | 0.98 | 0.12 | 0.30 | 0.54 | 0.02 | 0.00 | 0.00 | 0.70 (0.34–1.33) | 0.52 (0.38–0.86) |
| `gather@product` | 1.47 | 0.11 | 0.26 | 1.05 | 0.05 | 0.00 | 0.00 | 0.72 (0.38–1.39) | 1.14 (0.72–1.99) |
| `shared-each-low` | 1.42 | 0.12 | 0.60 | 0.71 | 0.00 | 0.00 | 0.00 | 1.73 (0.79–4.45) | 0.55 (0.41–0.88) |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | tokens 7, the model was done 1 | – | 0/36 | 0 | 7 | 1 | 1 | 0 | 0 | 0 |
| `gather-each-low@adjusted` | calls 3, tokens 2, failed: timeout 1 | answered 23 | 5/28 | 1 | 5 | 0 | 2 | 0 | 1 | 2 |
| `gather-each-low@product` | tokens 9 | answered 39, refused 2 | 2/41 | 2 | 6 | 0 | 0 | 0 | 0 | 0 |
| `gather-each@product` | tokens 8 | answered 35, refused 2 | 3/37 | 2 | 5 | 0 | 1 | 0 | 0 | 1 |
| `gather-low@product` | tokens 8 | – | 0/36 | 0 | 6 | 0 | 1 | 0 | 0 | 0 |
| `gather@product` | tokens 8 | – | 5/37 | 1 | 7 | 2 | 1 | 0 | 0 | 0 |
| `shared-each-low` | tokens 7, the model was done 1, calls 1 | – | 0/42 | 0 | 5 | 0 | 0 | 0 | 0 | 1 |

## Failed calls

Where a call failed, not why. An answer to all Seeds is joint. A call that a budget refused never started and is not in here.

| Arm | The call was for | It ended as | Calls | without usage | Longest, seconds | Runs | Runs that lost Seeds |
|---|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | joint answer | truncated | 1 | 0 | 85 | 1 | 0 |
| `gather-each-low@adjusted` | exploration | provider failure | 1 | 1 | 96 | 1 | 1 |
| `gather-each-low@adjusted` | exploration | timeout | 1 | 1 | 63 | 1 | 1 |
| `gather-each@product` | answer to one Seed | provider failure | 1 | 1 | 36 | 1 | 0 |
| `gather@product` | joint answer | truncated | 2 | 0 | 117 | 2 | 1 |
| `shared-each-low` | planning | provider failure | 1 | 1 | 2 | 1 | 0 |

## Lost Seeds by the failures of their run

Each run with a loss once, with all its failures in the order in which the calls started. "a call was refused" stands last, because the record does not say when.

| Arm | Failures of the run | Runs | Lost Seeds |
|---|---:|---:|---:|
| `gather-each-low@adjusted` | exploration: provider failure, then exploration: timeout | 1 | 5/5 |
| `gather-each-low@product` | a call was refused | 2 | 2/10 |
| `gather-each@product` | a call was refused | 2 | 3/10 |
| `gather@product` | joint answer: truncated, then a call was refused | 1 | 5/5 |
