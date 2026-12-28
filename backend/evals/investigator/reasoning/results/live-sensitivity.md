# What the totals hide

Written by scripts/experiment-sensitivity.ts from `live.json`. Reference: `group`.

## Resources of one group of Seeds

All calls and tokens of a run, whichever limit they counted against. The limits of the product for one unit are 10 calls and 60,000 tokens. *Adjusted* counts a cached token as a fiftieth, and every other token, also of output, as one. It is no price.

| Arm | Runs | Calls, mean | max | over 10 | Raw tokens, mean | max | over 60,000 | Adjusted, mean | max | over 60,000 | ¢ billed | ¢ without cache | Seconds |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| group | 30 | 4.4 | 6 | 0/30 | 57,741 | 78,078 | 16/30 | 32,064 | 54,205 | 0/30 | 1.41 | 1.80 | 90 |
| answers-low | 15 | 4.9 | 7 | 0/15 | 54,964 | 68,018 | 6/15 | 25,753 | 39,911 | 0/15 | 1.03 | 1.47 | 66 |
| count-new | 15 | 5.3 | 8 | 0/15 | 64,137 | 99,140 | 8/15 | 24,298 | 51,847 | 0/15 | 1.05 | 1.64 | 74 |
| count-new-reserve | 15 | 5.5 | 7 | 0/15 | 68,855 | 104,991 | 7/15 | 28,188 | 60,585 | 1/15 | 1.16 | 1.77 | 82 |
| group-large | 15 | 5.3 | 7 | 0/15 | 72,626 | 107,584 | 9/15 | 25,186 | 39,891 | 0/15 | 1.12 | 1.83 | 76 |
| low-everywhere | 30 | 4.8 | 7 | 0/30 | 50,146 | 63,081 | 5/30 | 23,925 | 46,774 | 0/30 | 0.95 | 1.34 | 61 |
| reserve | 15 | 4.8 | 6 | 0/15 | 56,794 | 75,885 | 7/15 | 29,198 | 49,166 | 0/15 | 1.24 | 1.66 | 82 |
| shared-each | 15 | 10.3 | 12 | 8/15 | 131,917 | 178,085 | 15/15 | 35,605 | 59,339 | 0/15 | 1.47 | 2.91 | 74 |
| shared-each-low | 30 | 10.4 | 14 | 14/30 | 133,741 | 180,552 | 30/30 | 33,707 | 62,493 | 1/30 | 1.32 | 2.82 | 68 |
| solo | 15 | 23.3 | 33 | 15/15 | 173,783 | 257,092 | 15/15 | 49,689 | 70,688 | 3/15 | 1.87 | 3.74 | 48 |
| solo-share | 15 | 10.7 | 13 | 9/15 | 48,832 | 61,568 | 2/15 | 30,484 | 42,752 | 0/15 | 1.33 | 1.61 | 30 |

## `low-everywhere` against `group`

| Weighted by | Independent units | `group` | `low-everywhere` | Points |
|---|---:|---:|---:|---:|
| Expectation | 66 | 68% | 67% | −2 |
| Scenario | 5 | 78% | 74% | −3 |
| Family of scenarios | 4 | 82% | 78% | −4 |

An expectation counts once per run, so repetitions are in the first row and are no independent observations.

| Scenario | Topic | `group` | `low-everywhere` | Gain |
|---|---:|---:|---:|---:|
| cleanup-target | temperature-history | 5/6 | 5/6 | 0 |
| contractor-card-stated | amber-card | 6/6 | 5/6 | -1 |
| four-changes | amber-card | 0/6 | 0/6 | 0 |
| four-changes | loan-days | 6/6 | 6/6 | 0 |
| four-changes | phone-limit | 6/6 | 6/6 | 0 |
| four-changes | temperature-history | 5/6 | 2/6 | -3 |
| four-changes-stated | amber-card | 0/6 | 0/6 | 0 |
| four-changes-stated | loan-days | 5/6 | 6/6 | 1 |
| four-changes-stated | phone-limit | 5/6 | 6/6 | 1 |
| four-changes-stated | temperature-history | 2/6 | 3/6 | 1 |
| stall-refund-told | stall-limit | 5/6 | 5/6 | 0 |

Net gain -1: four-changes-stated 3, cleanup-target 0, stall-refund-told 0, contractor-card-stated -1, four-changes -3.

| Without the family | `group` | `low-everywhere` | Net gain | Points by scenario | Billed cost | Cost without cache | Reasoning |
|---|---:|---:|---:|---:|---:|---:|---:|
| cleanup-target | 40/60 | 39/60 | -1 | −4 | 0.66 | 0.73 | 0.59 |
| contractor-card-stated | 39/60 | 39/60 | 0 | +0 | 0.69 | 0.75 | 0.60 |
| four-changes+four-changes-stated | 16/18 | 15/18 | -1 | −6 | 0.68 | 0.78 | 0.61 |
| stall-refund-told | 40/60 | 39/60 | -1 | −4 | 0.66 | 0.74 | 0.59 |

## `shared-each-low` against `group`

| Weighted by | Independent units | `group` | `shared-each-low` | Points |
|---|---:|---:|---:|---:|
| Expectation | 66 | 68% | 88% | +20 |
| Scenario | 5 | 78% | 93% | +16 |
| Family of scenarios | 4 | 82% | 96% | +14 |

An expectation counts once per run, so repetitions are in the first row and are no independent observations.

| Scenario | Topic | `group` | `shared-each-low` | Gain |
|---|---:|---:|---:|---:|
| cleanup-target | temperature-history | 5/6 | 6/6 | 1 |
| contractor-card-stated | amber-card | 6/6 | 6/6 | 0 |
| four-changes | amber-card | 0/6 | 2/6 | 2 |
| four-changes | loan-days | 6/6 | 6/6 | 0 |
| four-changes | phone-limit | 6/6 | 6/6 | 0 |
| four-changes | temperature-history | 5/6 | 4/6 | -1 |
| four-changes-stated | amber-card | 0/6 | 4/6 | 4 |
| four-changes-stated | loan-days | 5/6 | 6/6 | 1 |
| four-changes-stated | phone-limit | 5/6 | 6/6 | 1 |
| four-changes-stated | temperature-history | 2/6 | 6/6 | 4 |
| stall-refund-told | stall-limit | 5/6 | 6/6 | 1 |

Net gain 13: four-changes-stated 10, cleanup-target 1, four-changes 1, stall-refund-told 1, contractor-card-stated 0.

| Without the family | `group` | `shared-each-low` | Net gain | Points by scenario | Billed cost | Cost without cache | Reasoning |
|---|---:|---:|---:|---:|---:|---:|---:|
| cleanup-target | 40/60 | 52/60 | 12 | +16 | 0.91 | 1.50 | 0.80 |
| contractor-card-stated | 39/60 | 52/60 | 13 | +20 | 0.96 | 1.56 | 0.83 |
| four-changes+four-changes-stated | 16/18 | 18/18 | 2 | +11 | 0.91 | 1.62 | 0.79 |
| stall-refund-told | 40/60 | 52/60 | 12 | +16 | 0.96 | 1.62 | 0.83 |
