# separation

Written by scripts/experiment-separation-report.ts. Reference: `together@product`. Code: 1c71782, 0db8bc6. One run is one group of Seeds. Cost is the list price off-peak. Ratios have 95% bootstrap intervals over whole cases.

## Outcomes

| Arm | Runs | Pass | Partial | Fail | Reader | Ask | None | Uncertain | Missed questions | Needless questions | By scenario | By family | Net gain | without the best family | Scenarios better, worse |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 24 | 46/64 | 5 | 13 | 0 | 16/30 | 18/22 | 12/12 | 9/30 | 3/22 | 69% | 69% | – | – | – |
| `gather-each-low@adjusted` | 24 | 51/64 | 9 | 4 | 0 | 18/30 | 21/22 | 12/12 | 4/30 | 0/22 | 80% | 80% | 5 | 3 | 5, 2 |
| `gather-each-low@product` | 24 | 38/64 | 6 | 20 | 0 | 11/30 | 15/22 | 12/12 | 14/30 | 5/22 | 56% | 56% | -8 | -8 | 0, 6 |
| `gather-each@product` | 24 | 33/64 | 6 | 24 | 1 | 8/30 | 15/22 | 10/12 | 16/30 | 6/22 | 50% | 50% | -13 | -14 | 1, 7 |
| `gather-low@product` | 24 | 45/64 | 7 | 12 | 0 | 15/30 | 18/22 | 12/12 | 8/30 | 4/22 | 69% | 69% | -1 | -3 | 2, 3 |
| `gather@product` | 24 | 47/64 | 7 | 10 | 0 | 17/30 | 19/22 | 11/12 | 7/30 | 2/22 | 72% | 72% | 1 | -1 | 3, 2 |
| `shared-each-low` | 24 | 55/64 | 4 | 5 | 0 | 22/30 | 21/22 | 12/12 | 4/30 | 1/22 | 85% | 85% | 9 | 7 | 6, 0 |

## How far the required evidence got

| Arm | Required | Returned | Opened | by the model | For its Seed | Presented | Cited | All of it opened | Pass of these | Middle record opened | End opened after it | Paths found |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 82 | 69 | 63 | 0 | 60 | 63 | 54 | 33/48 | 30/33 | 21/26 | 14/21 | 12/26 |
| `gather-each-low@adjusted` | 82 | 71 | 70 | 7 | 68 | 70 | 67 | 37/48 | 35/37 | 24/26 | 16/24 | 14/26 |
| `gather-each-low@product` | 82 | 65 | 53 | 1 | 46 | 53 | 41 | 28/48 | 22/28 | 16/26 | 11/16 | 7/26 |
| `gather-each@product` | 82 | 65 | 54 | 2 | 47 | 53 | 41 | 24/48 | 19/24 | 18/26 | 8/18 | 6/26 |
| `gather-low@product` | 82 | 71 | 68 | 1 | 66 | 68 | 56 | 34/48 | 29/34 | 23/26 | 14/23 | 11/26 |
| `gather@product` | 82 | 70 | 70 | 6 | 67 | 70 | 61 | 38/48 | 32/38 | 24/26 | 18/24 | 13/26 |
| `shared-each-low` | 82 | 73 | 72 | 5 | 70 | 72 | 69 | 40/48 | 39/40 | 24/26 | 19/24 | 18/26 |

## Allowance and use, per group

An allowance refuses a call once it is used up. A call that has started is never stopped by it, so a run can go beyond it: it is a soft admission budget and no ceiling. Units: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Allowance | Call limit | Calls, mean | max | Used, mean | median | P95 | max | Runs beyond it | beyond, mean of these | max | all together | Calls refused | Runs with unknown usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 60,000 raw | 10 | 4.4 | 5 | 56,615 | 56,721 | 69,783 | 70,167 | 6/24 | 6,300 | 10,167 | 37,801 | 1 | 1 |
| `gather-each-low@adjusted` | 60,000 adjusted | 10 | 8.9 | 10 | 35,188 | 35,155 | 43,136 | 47,051 | 0/24 | 0 | 0 | 0 | 0 | 0 |
| `gather-each-low@product` | 60,000 raw | 10 | 6.6 | 7 | 60,629 | 61,523 | 68,148 | 71,109 | 14/24 | 4,341 | 11,109 | 60,772 | 4 | 0 |
| `gather-each@product` | 60,000 raw | 10 | 6.5 | 7 | 63,042 | 63,243 | 70,380 | 70,625 | 16/24 | 6,263 | 10,625 | 100,213 | 6 | 0 |
| `gather-low@product` | 60,000 raw | 10 | 4.8 | 6 | 54,637 | 56,984 | 65,289 | 65,492 | 6/24 | 2,307 | 5,492 | 13,841 | 1 | 0 |
| `gather@product` | 60,000 raw | 10 | 4.7 | 5 | 59,672 | 60,244 | 73,528 | 76,946 | 12/24 | 7,245 | 16,946 | 86,941 | 2 | 1 |
| `shared-each-low` | as named | as named | 10.2 | 13 | – | – | – | – | – | – | – | – | – |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 1.45 | 1.46 | 0.80 | 2.02 | 0.31 | 1.85 | 1.79 | 65% | 0.75 | 0.34 | – | 101 | 144 | 180 |
| `gather-each-low@adjusted` | 1.32 | 1.31 | 0.78 | 1.72 | 0.25 | 1.68 | 2.37 | 82% | 0.62 | 0.29 | 72% | 70 | 92 | 110 |
| `gather-each-low@product` | 0.94 | 0.88 | 0.65 | 1.46 | 0.21 | 1.28 | 1.49 | 78% | 0.59 | 0.21 | 6% | 49 | 74 | 88 |
| `gather-each@product` | 1.12 | 1.12 | 0.84 | 1.53 | 0.19 | 1.44 | 1.66 | 78% | 0.82 | 0.25 | 32% | 60 | 74 | 84 |
| `gather-low@product` | 1.09 | 1.08 | 0.71 | 1.63 | 0.21 | 1.41 | 1.48 | 67% | 0.58 | 0.24 | 6% | 69 | 93 | 109 |
| `gather@product` | 1.39 | 1.42 | 0.45 | 1.86 | 0.34 | 1.86 | 1.79 | 68% | 0.71 | 0.33 | 60% | 104 | 131 | 180 |
| `shared-each-low` | 1.55 | 1.51 | 1.11 | 2.18 | 0.24 | 2.05 | 3.02 | 85% | 0.68 | 0.34 | 91% | 87 | 118 | 136 |

## By phase, per group

What a call was for, whether or not it succeeded. *Either* had tools and could have explored or answered, and failed before it showed which. The parts of every run add up to its whole.

| Arm | Rounds | Reasoning, all | planning | exploration | final answer | repair | exploration or answer | unknown | Visible output |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 2.2 | 17,815 | 1,355 | 2,711 | 13,674 | 76 | 0 | 0 | 2,995 |
| `gather-each-low@adjusted` | 3.2 | 14,199 | 1,330 | 4,164 | 8,433 | 272 | 0 | 0 | 3,379 |
| `gather-each-low@product` | 1.0 | 10,456 | 1,426 | 883 | 7,736 | 411 | 0 | 0 | 2,373 |
| `gather-each@product` | 1.0 | 13,532 | 1,182 | 987 | 11,025 | 338 | 0 | 0 | 2,436 |
| `gather-low@product` | 2.6 | 11,649 | 1,356 | 2,626 | 7,292 | 374 | 0 | 0 | 3,003 |
| `gather@product` | 2.5 | 17,021 | 1,347 | 2,906 | 12,587 | 181 | 0 | 0 | 2,939 |
| `shared-each-low` | 4.3 | 17,136 | 1,232 | 7,194 | 8,510 | 200 | 0 | 0 | 3,903 |

| Arm | ¢, all | planning | exploration | final answer | repair | exploration or answer | unknown | Ratio of reasoning, exploration | answer and repair |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | 1.45 | 0.12 | 0.32 | 1.00 | 0.01 | 0.00 | 0.00 | – | – |
| `gather-each-low@adjusted` | 1.32 | 0.11 | 0.45 | 0.72 | 0.03 | 0.00 | 0.00 | 1.54 (1.13–2.15) | 0.63 (0.53–0.76) |
| `gather-each-low@product` | 0.94 | 0.12 | 0.14 | 0.64 | 0.03 | 0.00 | 0.00 | 0.33 (0.20–0.54) | 0.59 (0.49–0.70) |
| `gather-each@product` | 1.12 | 0.10 | 0.15 | 0.85 | 0.03 | 0.00 | 0.00 | 0.36 (0.23–0.56) | 0.83 (0.70–0.98) |
| `gather-low@product` | 1.09 | 0.11 | 0.32 | 0.62 | 0.04 | 0.00 | 0.00 | 0.97 (0.72–1.30) | 0.56 (0.46–0.68) |
| `gather@product` | 1.39 | 0.11 | 0.34 | 0.93 | 0.01 | 0.00 | 0.00 | 1.07 (0.77–1.59) | 0.93 (0.75–1.13) |
| `shared-each-low` | 1.55 | 0.11 | 0.69 | 0.73 | 0.03 | 0.00 | 0.00 | 2.65 (1.91–3.88) | 0.63 (0.53–0.74) |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | tokens 22, failed: timeout 1, the model was done 1 | – | 8/110 | 2 | 15 | 1 | 2 | 0 | 1 | 1 |
| `gather-each-low@adjusted` | calls 19, tokens 5 | answered 110 | 0/110 | 0 | 16 | 0 | 3 | 0 | 0 | 0 |
| `gather-each-low@product` | tokens 24 | answered 107, refused 3 | 1/110 | 1 | 22 | 0 | 3 | 0 | 0 | 0 |
| `gather-each@product` | tokens 24 | answered 107, refused 3 | 4/110 | 3 | 19 | 0 | 2 | 0 | 0 | 0 |
| `gather-low@product` | tokens 24 | – | 1/110 | 1 | 20 | 0 | 3 | 0 | 0 | 0 |
| `gather@product` | tokens 22, failed: timeout 1, the model was done 1 | – | 9/110 | 2 | 10 | 1 | 1 | 0 | 1 | 1 |
| `shared-each-low` | tokens 19, the model was done 4, calls 1 | – | 0/110 | 0 | 13 | 0 | 4 | 0 | 0 | 0 |

## Failed calls

Where a call failed, not why. An answer to all Seeds is joint. A call that a budget refused never started and is not in here.

| Arm | The call was for | It ended as | Calls | without usage | Longest, seconds | Runs | Runs that lost Seeds |
|---|---:|---:|---:|---:|---:|---:|---:|
| `together@product` | joint answer | truncated | 1 | 0 | 90 | 1 | 1 |
| `together@product` | repair | timeout | 1 | 1 | 52 | 1 | 1 |
| `gather@product` | joint answer | timeout | 1 | 1 | 145 | 1 | 1 |
| `gather@product` | joint answer | truncated | 1 | 0 | 101 | 1 | 1 |

## Lost Seeds by the failures of their run

Each run with a loss once, with all its failures in the order in which the calls started. "a call was refused" stands last, because the record does not say when.

| Arm | Failures of the run | Runs | Lost Seeds |
|---|---:|---:|---:|
| `together@product` | joint answer: truncated, then a call was refused | 1 | 4/4 |
| `together@product` | repair: timeout | 1 | 4/4 |
| `gather-each-low@product` | a call was refused | 1 | 1/5 |
| `gather-each@product` | a call was refused | 3 | 4/15 |
| `gather-low@product` | a call was refused | 1 | 1/4 |
| `gather@product` | joint answer: truncated, then a call was refused | 1 | 5/5 |
| `gather@product` | joint answer: timeout | 1 | 4/4 |
