# references

Written by scripts/experiment-separation-report.ts. Reference: `together@wide`. Code: 1c71782. One run is one group of Seeds. Cost is the list price off-peak. Ratios have 95% bootstrap intervals over whole cases.

## Outcomes

| Arm | Runs | Pass | Partial | Fail | Reader | Ask | None | Uncertain | Missed questions | Needless questions | By scenario | By family | Net gain | without the best family | Scenarios better, worse |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@wide` | 8 | 21/26 | 2 | 3 | 0 | 9/12 | 9/10 | 3/4 | 2/12 | 0/10 | 80% | 80% | – | – | – |

## How far the required evidence got

| Arm | Required | Returned | Opened | by the model | For its Seed | Presented | Cited | All of it opened | Pass of these | Middle record opened | End opened after it | Paths found |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@wide` | 40 | 40 | 40 | 1 | 40 | 40 | 34 | 22/22 | 18/22 | 8/8 | 8/8 | 6/8 |

## Allowed and used, per group

Units of the token limit: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.

| Arm | Token limit | Call limit | Calls, mean | max | Raw, mean | max | Adjusted, mean | Price units, mean | max | Runs over the token limit | Calls refused |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@wide` | 400,000 raw | 24 | 5.3 | 7 | 67,211 | 94,933 | 25,534 | 77,197 | 124,203 | 0 | 0 |

## Money and time, per group

| Arm | ¢, mean | median | min | max | SD | P95 | ¢ without cache | Cached share of input | ¢ per pass | ¢ per completed Seed | Cached share to match | Seconds, mean | P95 | max |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@wide` | 1.16 | 1.04 | 0.42 | 1.86 | 0.57 | 1.86 | 1.78 | 85% | 0.44 | 0.36 | – | 84 | 180 | 180 |

## Exploring and answering, per group

| Arm | Rounds | Reasoning, all | exploring | answering | Ratio exploring | Ratio answering | Visible output | ¢ exploring | ¢ answering |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@wide` | 2.5 | 14,202 | 7,590 | 6,612 | – | – | 3,020 | 0.66 | 0.50 |

## How it ended

| Arm | Exploration ended by | Separate answers | Lost Seeds | Runs with a loss | Left open by the model | Cut off | Repairs | Repairs skipped | Timeouts | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `together@wide` | the model was done 7, failed: timeout 1 | – | 4/30 | 1 | 4 | 0 | 1 | 0 | 1 | 1 |
