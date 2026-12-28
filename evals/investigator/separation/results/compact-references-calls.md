# compact-references

Written by scripts/experiment-separation-report.ts. Reference: `final`. Code: f9c6662. One run is one group of Seeds. Cost is the list price off-peak. Ratios have 95% bootstrap intervals over whole cases.

## Outcomes

| Arm | Runs | Pass | Partial | Fail | Reader | Ask | None | Uncertain | Missed questions | Needless questions | By scenario | By family | Net gain | without the best family | Scenarios better, worse |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 8 | 25/26 | 1 | 0 | 0 | 12/12 | 9/10 | 4/4 | 0/12 | 0/10 | 97% | 97% | – | – | – |
| `compact` | 8 | 22/26 | 4 | 0 | 0 | 12/12 | 6/10 | 4/4 | 0/12 | 0/10 | 85% | 85% | -3 | -3 | 0, 2 |
| `compact-low` | 8 | 20/26 | 6 | 0 | 0 | 10/12 | 6/10 | 4/4 | 0/12 | 0/10 | 77% | 77% | -5 | -5 | 0, 3 |
| `low` | 8 | 24/26 | 2 | 0 | 0 | 12/12 | 8/10 | 4/4 | 0/12 | 0/10 | 94% | 94% | -1 | -1 | 0, 1 |

## How far the required evidence got

| Arm | Required | Returned | Opened | by the model | For its Seed | Presented | Cited | All of it opened | Pass of these | Middle record opened | End opened after it | Paths found |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 40 | 40 | 40 | 1 | 40 | 40 | 38 | 22/22 | 21/22 | 8/8 | 8/8 | 8/8 |
| `compact` | 40 | 40 | 40 | 1 | 40 | 40 | 34 | 22/22 | 18/22 | 8/8 | 8/8 | 8/8 |
| `compact-low` | 40 | 40 | 40 | 1 | 40 | 40 | 33 | 22/22 | 16/22 | 8/8 | 8/8 | 6/8 |
| `low` | 40 | 40 | 40 | 1 | 40 | 40 | 36 | 22/22 | 20/22 | 8/8 | 8/8 | 8/8 |

## Allowance and use, per group

An allowance refuses a call once it is used up. A call that has started is never stopped by it, so a run can go beyond it: it is a soft admission budget and no ceiling. Units: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Allowance | Call limit | Calls, mean | max | Used, mean | median | P95 | max | Runs beyond it | beyond, mean of these | max | all together | Calls refused | Runs with unknown usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | as named | as named | 1.1 | 2 | – | – | – | – | – | – | – | – | – |
| `compact` | as named | as named | 1.3 | 2 | – | – | – | – | – | – | – | – | – |
| `compact-low` | as named | as named | 1.3 | 2 | – | – | – | – | – | – | – | – | – |
| `low` | as named | as named | 1.0 | 1 | – | – | – | – | – | – | – | – | – |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 0.70 | 0.66 | 0.38 | 1.07 | 0.24 | 1.07 | 0.76 | 51% | 0.22 | 0.19 | – | 54 | 80 | 80 |
| `compact` | 0.83 | 0.85 | 0.39 | 1.10 | 0.22 | 1.10 | 0.87 | 38% | 0.30 | 0.22 | – | 78 | 123 | 123 |
| `compact-low` | 0.58 | 0.49 | 0.31 | 1.18 | 0.28 | 1.18 | 0.63 | 41% | 0.23 | 0.15 | 0% | 51 | 103 | 103 |
| `low` | 0.49 | 0.45 | 0.23 | 0.83 | 0.23 | 0.83 | 0.53 | 33% | 0.16 | 0.13 | 0% | 34 | 62 | 62 |

## By phase, per group

What a call was for, whether or not it succeeded. *Either* had tools and could have explored or answered, and failed before it showed which. The parts of every run add up to its whole.

| Arm | Rounds | Reasoning, all | planning | exploration | final answer | repair | exploration or answer | unknown | Visible output |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 3.1 | 9,453 | 0 | 0 | 9,453 | 0 | 0 | 0 | 1,235 |
| `compact` | 3.1 | 11,411 | 0 | 0 | 11,104 | 307 | 0 | 0 | 1,000 |
| `compact-low` | 3.1 | 7,363 | 0 | 0 | 6,657 | 706 | 0 | 0 | 883 |
| `low` | 3.1 | 5,647 | 0 | 0 | 5,647 | 0 | 0 | 0 | 1,131 |

| Arm | ¢, all | planning | exploration | final answer | repair | exploration or answer | unknown | Ratio of reasoning, exploration | answer and repair |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | 0.70 | 0.00 | 0.00 | 0.70 | 0.00 | 0.00 | 0.00 | – | – |
| `compact` | 0.83 | 0.00 | 0.00 | 0.80 | 0.02 | 0.00 | 0.00 | – | 1.21 (0.94–1.56) |
| `compact-low` | 0.58 | 0.00 | 0.00 | 0.52 | 0.05 | 0.00 | 0.00 | – | 0.78 (0.50–1.26) |
| `low` | 0.49 | 0.00 | 0.00 | 0.49 | 0.00 | 0.00 | 0.00 | – | 0.60 (0.41–0.76) |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `final` | calls 8 | – | 0/30 | 0 | 5 | 0 | 0 | 0 | 0 | 1 |
| `compact` | calls 8 | – | 0/30 | 0 | 6 | 0 | 1 | 0 | 0 | 1 |
| `compact-low` | calls 8 | – | 0/30 | 0 | 6 | 0 | 1 | 0 | 0 | 1 |
| `low` | calls 8 | – | 0/30 | 0 | 6 | 0 | 0 | 0 | 0 | 0 |

## Failed calls

Where a call failed, not why. An answer to all Seeds is joint. A call that a budget refused never started and is not in here.

| Arm | The call was for | It ended as | Calls | without usage | Longest, seconds | Runs | Runs that lost Seeds |
|---|---:|---:|---:|---:|---:|---:|---:|
| `final` | joint answer | provider failure | 1 | 1 | 20 | 1 | 0 |
| `compact` | joint answer | provider failure | 1 | 1 | 51 | 1 | 0 |
| `compact-low` | joint answer | provider failure | 1 | 1 | 51 | 1 | 0 |

## Lost Seeds by the failures of their run

Each run with a loss once, with all its failures in the order in which the calls started. "a call was refused" stands last, because the record does not say when.

| Arm | Failures of the run | Runs | Lost Seeds |
|---|---:|---:|---:|
