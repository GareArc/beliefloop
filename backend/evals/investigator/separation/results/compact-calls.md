# compact

Written by scripts/experiment-separation-report.ts. Reference: `final`. Code: f9c6662. One run is one group of Seeds. Cost is the list price off-peak. Ratios have 95% bootstrap intervals over whole cases.

## Outcomes

| Arm | Runs | Pass | Partial | Fail | Reader | Ask | None | Uncertain | Missed questions | Needless questions | By scenario | By family | Net gain | without the best family | Scenarios better, worse |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 24 | 51/64 | 8 | 5 | 0 | 18/30 | 21/22 | 12/12 | 5/30 | 0/22 | 80% | 80% | – | – | – |
| `compact` | 24 | 45/64 | 9 | 10 | 0 | 15/30 | 18/22 | 12/12 | 8/30 | 2/22 | 70% | 70% | -6 | -6 | 0, 3 |
| `compact-low` | 24 | 45/64 | 10 | 9 | 0 | 14/30 | 20/22 | 11/12 | 7/30 | 1/22 | 72% | 72% | -6 | -6 | 0, 4 |
| `low` | 24 | 50/64 | 7 | 7 | 0 | 17/30 | 21/22 | 12/12 | 6/30 | 1/22 | 78% | 78% | -1 | -1 | 0, 1 |

## How far the required evidence got

| Arm | Required | Returned | Opened | by the model | For its Seed | Presented | Cited | All of it opened | Pass of these | Middle record opened | End opened after it | Paths found |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 82 | 71 | 70 | 7 | 67 | 70 | 66 | 37/48 | 35/37 | 24/26 | 16/24 | 14/26 |
| `compact` | 82 | 71 | 70 | 7 | 66 | 70 | 59 | 37/48 | 29/37 | 24/26 | 16/24 | 12/26 |
| `compact-low` | 82 | 71 | 70 | 7 | 66 | 70 | 65 | 37/48 | 30/37 | 24/26 | 16/24 | 11/26 |
| `low` | 82 | 71 | 70 | 7 | 66 | 70 | 65 | 37/48 | 34/37 | 24/26 | 16/24 | 13/26 |

## Allowance and use, per group

An allowance refuses a call once it is used up. A call that has started is never stopped by it, so a run can go beyond it: it is a soft admission budget and no ceiling. Units: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Allowance | Call limit | Calls, mean | max | Used, mean | median | P95 | max | Runs beyond it | beyond, mean of these | max | all together | Calls refused | Runs with unknown usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | as named | as named | 1.2 | 2 | – | – | – | – | – | – | – | – | – |
| `compact` | as named | as named | 1.3 | 2 | – | – | – | – | – | – | – | – | – |
| `compact-low` | as named | as named | 1.2 | 2 | – | – | – | – | – | – | – | – | – |
| `low` | as named | as named | 1.2 | 2 | – | – | – | – | – | – | – | – | – |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 1.07 | 1.07 | 0.54 | 1.96 | 0.29 | 1.56 | 1.13 | 32% | 0.50 | 0.23 | – | 80 | 107 | 149 |
| `compact` | 1.27 | 1.10 | 0.59 | 2.54 | 0.47 | 2.14 | 1.34 | 37% | 0.68 | 0.29 | – | 104 | 172 | 274 |
| `compact-low` | 0.77 | 0.68 | 0.42 | 1.68 | 0.30 | 1.29 | 0.81 | 26% | 0.41 | 0.17 | 0% | 58 | 124 | 129 |
| `low` | 0.58 | 0.56 | 0.25 | 1.04 | 0.22 | 0.99 | 0.73 | 95% | 0.28 | 0.13 | 0% | 51 | 87 | 98 |

## By phase, per group

What a call was for, whether or not it succeeded. *Either* had tools and could have explored or answered, and failed before it showed which. The parts of every run add up to its whole.

| Arm | Rounds | Reasoning, all | planning | exploration | final answer | repair | exploration or answer | unknown | Visible output |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 3.2 | 14,189 | 0 | 0 | 13,364 | 825 | 0 | 0 | 1,610 |
| `compact` | 3.2 | 18,031 | 0 | 0 | 15,613 | 2,419 | 0 | 0 | 1,083 |
| `compact-low` | 3.2 | 9,567 | 0 | 0 | 8,651 | 917 | 0 | 0 | 1,124 |
| `low` | 3.2 | 8,017 | 0 | 0 | 7,608 | 409 | 0 | 0 | 1,400 |

| Arm | ¢, all | planning | exploration | final answer | repair | exploration or answer | unknown | Ratio of reasoning, exploration | answer and repair |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 1.07 | 0.00 | 0.00 | 1.00 | 0.07 | 0.00 | 0.00 | – | – |
| `compact` | 1.27 | 0.00 | 0.00 | 1.11 | 0.16 | 0.00 | 0.00 | – | 1.27 (1.08–1.49) |
| `compact-low` | 0.77 | 0.00 | 0.00 | 0.70 | 0.07 | 0.00 | 0.00 | – | 0.67 (0.57–0.80) |
| `low` | 0.58 | 0.00 | 0.00 | 0.54 | 0.03 | 0.00 | 0.00 | – | 0.56 (0.46–0.67) |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | calls 24 | – | 0/110 | 0 | 14 | 1 | 5 | 0 | 0 | 0 |
| `compact` | calls 24 | – | 4/110 | 1 | 15 | 5 | 7 | 0 | 0 | 0 |
| `compact-low` | calls 24 | – | 0/110 | 0 | 14 | 0 | 4 | 0 | 0 | 0 |
| `low` | calls 24 | – | 0/110 | 0 | 14 | 0 | 3 | 0 | 0 | 1 |

## Failed calls

Where a call failed, not why. An answer to all Seeds is joint. A call that a budget refused never started and is not in here.

| Arm | The call was for | It ended as | Calls | without usage | Longest, seconds | Runs | Runs that lost Seeds |
|---|---:|---:|---:|---:|---:|---:|---:|
| `final` | joint answer | truncated | 1 | 0 | 94 | 1 | 0 |
| `compact` | joint answer | truncated | 4 | 0 | 105 | 4 | 1 |
| `compact` | repair | truncated | 1 | 0 | 168 | 1 | 1 |
| `low` | joint answer | provider failure | 1 | 1 | 51 | 1 | 0 |

## Lost Seeds by the failures of their run

Each run with a loss once, with all its failures in the order in which the calls started. "a call was refused" stands last, because the record does not say when.

| Arm | Failures of the run | Runs | Lost Seeds |
|---|---:|---:|---:|
| `compact` | joint answer: truncated, then repair: truncated | 1 | 4/4 |
