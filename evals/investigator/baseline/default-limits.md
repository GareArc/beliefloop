# Audit of recorded investigations

Written by scripts/audit-investigation.ts from recorded runs. Tokens are reported by the vendor. Costs are list prices applied to them. Tokens per part of a request are estimates from characters.

Evaluation version 3. Code of the runs: 3ff060d0cd47d95c009f6006800b2c9fe0fecd0c (6 runs), 818cf38269475a582b0c01d267b6b75627dd7753 (60 runs). Prices from https://api-docs.deepseek.com/quick_start/pricing, checked on 2026-12-27.

Batches: my5lz88k (60 runs), my5mu1qk (6 runs). Repetitions are counted within a batch. Runs without an experiment are not paired.

## grouped, all capabilities, 60000/60000 tokens, 10 calls, seeds all

66 runs, 66 units, 315 Seeds. 0 units have no recorded outcome.

### Tokens and cost by operation and model

| Operation | model | Calls | Retries | Failed | of them cut off | Input | of it cached | uncached | Output | of it reasoning | List cost, off-peak | List cost, peak | Share of cost | Latency median / P95 | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| exploration \| deepseek/deepseek-flash | 154 | 0 | 0 | 0 | 1,436,848 | 1,129,216 | 307,632 | 165,627 | 128,513 | 14.891 ¢ | 29.782 ¢ | 22.9% | 2.3 s / 17.4 s | 0 |
| final answer, fresh context \| deepseek/deepseek-flash | 26 | 0 | 0 | 0 | 216,897 | 77,184 | 139,713 | 311,682 | 279,459 | 20.820 ¢ | 41.640 ¢ | 32.1% | 53.1 s / 83.2 s | 0 |
| final answer, same conversation \| deepseek/deepseek-flash | 37 | 0 | 0 | 0 | 392,001 | 361,344 | 30,657 | 268,812 | 226,510 | 16.697 ¢ | 33.394 ¢ | 25.7% | 24.7 s / 58.2 s | 0 |
| planning \| deepseek/deepseek-flash | 66 | 0 | 0 | 0 | 126,572 | 87,662 | 38,910 | 99,756 | 65,713 | 6.595 ¢ | 13.191 ¢ | 10.2% | 6.5 s / 10.0 s | 0 |
| repair \| deepseek/deepseek-flash | 5 | 0 | 0 | 0 | 34,056 | 13,440 | 20,616 | 25,850 | 21,218 | 1.864 ¢ | 3.729 ¢ | 2.9% | 18.5 s / 23.6 s | 0 |
| unfinished or failed \| deepseek/deepseek-flash | 3 | 0 | 3 | 3 | 27,618 | 14,720 | 12,898 | 64,000 | 63,265 | 4.038 ¢ | 8.076 ¢ | 6.2% | 74.1 s / 85.1 s | 0 |
| All generation | 291 | 0 | 3 | 3 | 2,233,992 | 1,683,566 | 550,426 | 935,727 | 784,678 | 64.905 ¢ | 129.810 ¢ | 100.0% | 5.2 s / 58.2 s | 0 |

Local models report no usage and have no price: embedding | transformers.js/Xenova/multilingual-e5-small, 1270 calls, median 13 ms.

Of the list cost, off-peak: output 86.5%, uncached input 12.7%, cached input 0.8%.

### Per unit

| Measure | n | mean | median | min | max | SD | P95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Generative calls | 66 | 4.4 | 4.0 | 2.0 | 6.0 | 0.8 | 6.0 |
| Input tokens | 66 | 33,848 | 35,180 | 11,174 | 47,006 | 7,758 | 44,369 |
| Cached input tokens | 66 | 25,509 | 26,176 | 7,677 | 37,248 | 6,167 | 34,560 |
| Output tokens | 66 | 14,178 | 12,711 | 3,472 | 33,919 | 7,764 | 28,966 |
| Reasoning tokens | 66 | 11,889 | 10,347 | 2,040 | 32,350 | 7,502 | 25,658 |
| List cost, off-peak | 66 | 0.983 ¢ | 0.862 ¢ | 0.297 ¢ | 2.284 ¢ | 0.506 ¢ | 2.004 ¢ |
| Wall time | 66 | 56.6 s | 50.3 s | 16.4 s | 135.1 s | 29.8 s | 110.9 s |
| Model time | 66 | 54.5 s | 48.4 s | 14.8 s | 132.5 s | 29.6 s | 108.6 s |
| Search time, summed | 66 | 1.4 s | 1.3 s | 0.8 s | 2.4 s | 0.3 s | 1.9 s |

### What the requests are made of

Estimated tokens: the reported input tokens of each request, spread by characters.

| Part | Estimated tokens | All | planning | exploration | final answer, fresh context | final answer, same conversation | unfinished or failed | repair |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| instructions | 512,095 | 22.9% | 17.1% | 23.3% | 23.8% | 22.3% | 23.0% | 29.7% |
| tool descriptions | 320,447 | 14.3% | 0.0% | 17.6% | 0.0% | 16.8% | 6.2% | 0.0% |
| output schema | 251,045 | 11.2% | 4.5% | 11.7% | 11.9% | 11.2% | 11.5% | 14.8% |
| seeds | 202,259 | 9.1% | 34.4% | 7.6% | 8.4% | 7.0% | 7.2% | 7.5% |
| record content | 153,480 | 6.9% | 0.0% | 7.0% | 10.9% | 6.4% | 8.8% | 7.5% |
| record scope | 218,913 | 9.8% | 0.0% | 9.9% | 15.5% | 9.2% | 13.0% | 12.0% |
| record administration | 180,427 | 8.1% | 0.0% | 7.9% | 14.7% | 7.1% | 13.1% | 11.1% |
| source text | 9,303 | 0.4% | 0.0% | 0.0% | 3.3% | 0.0% | 3.7% | 3.0% |
| plan and first hits | 136,721 | 6.1% | 43.2% | 3.9% | 4.2% | 3.7% | 4.5% | 2.6% |
| queries so far | 103,954 | 4.7% | 0.0% | 4.9% | 5.8% | 4.6% | 5.1% | 3.4% |
| hit lists | 6,407 | 0.3% | 0.0% | 0.3% | 0.0% | 0.6% | 0.1% | 0.0% |
| own tool calls | 30,022 | 1.3% | 0.0% | 1.3% | 0.0% | 2.8% | 0.8% | 0.0% |
| task text and notes | 108,919 | 4.9% | 0.7% | 4.7% | 1.4% | 8.5% | 2.9% | 8.5% |
| Sent before, by the previous request | 1,182,560 | 52.9% | 0.0% | 56.8% | 0.0% | 91.2% | 31.0% | 0.0% |

### Growth of the exploration request

| Round | n | mean | median | min | max | SD | P95 | Cached |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 66 | 8,207 | 7,959 | 6,511 | 11,166 | 1,123 | 10,767 | 59.4% |
| 2 | 64 | 9,970 | 9,539 | 7,230 | 17,455 | 2,150 | 14,575 | 90.4% |
| 3 | 48 | 10,698 | 10,599 | 7,767 | 13,949 | 1,492 | 12,842 | 90.8% |
| 4 | 13 | 10,433 | 10,546 | 8,787 | 11,839 | 893 | 11,839 | 93.0% |

### Retrieval

| Measure | Total | n | mean | median | min | max | SD | P95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| steps | 1,138 | 66 | 17.2 | 16.0 | 10.0 | 30.0 | 4.2 | 26.0 |
| stepsWithoutGain | 108 | 66 | 1.6 | 1.0 | 0.0 | 9.0 | 1.9 | 6.0 |
| queries | 1,335 | 66 | 20.2 | 20.0 | 15.0 | 31.0 | 3.3 | 26.0 |
| distinctQueries | 1,333 | 66 | 20.2 | 20.0 | 15.0 | 31.0 | 3.3 | 26.0 |
| nearDuplicateQueries | 115 | 66 | 1.7 | 1.0 | 0.0 | 10.0 | 2.1 | 5.0 |
| searches | 1,353 | 66 | 20.5 | 20.0 | 15.0 | 31.0 | 3.4 | 29.0 |
| unansweredSearches | 0 | 66 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| hits | 13,797 | 66 | 209.0 | 199.5 | 144.0 | 322.0 | 40.9 | 294.0 |
| uniqueCandidates | 1,737 | 66 | 26.3 | 24.0 | 9.0 | 53.0 | 11.7 | 51.0 |
| repeatedHits | 12,060 | 66 | 182.7 | 177.0 | 128.0 | 288.0 | 37.3 | 269.0 |
| beliefReads | 4,886 | 66 | 74.0 | 70.0 | 45.0 | 127.0 | 19.0 | 109.0 |
| repeatedBeliefReads | 3,207 | 66 | 48.6 | 46.0 | 31.0 | 103.0 | 15.5 | 83.0 |
| sourceReads | 220 | 66 | 3.3 | 2.5 | 0.0 | 17.0 | 2.6 | 9.0 |
| repeatedSourceReads | 0 | 66 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| capabilityCalls | 139 | 66 | 2.1 | 2.0 | 0.0 | 10.0 | 2.0 | 6.0 |
| searchMs | 90,071 | 66 | 1364.7 | 1335.5 | 788.0 | 2352.0 | 332.6 | 1949.0 |
| queries per Seed | – | 66 | 4.4 | 4.4 | 3.0 | 6.3 | 0.9 | 5.8 |

Steps by who asked: initial 315, plan 315, agent 502, answer 6.

| First by | Beliefs returned | of them adopted | Beliefs opened | of them adopted | Labelled evidence returned | Labelled evidence opened |
|---|---:|---:|---:|---:|---:|---:|
| initial | 991 | 235 | 891 | 216 | 69 | 60 |
| plan | 479 | 71 | 451 | 81 | 66 | 61 |
| agent | 267 | 18 | 333 | 27 | 21 | 34 |
| answer | 0 | 0 | 0 | 0 | 0 | 0 |
| repair | 0 | 0 | 0 | 0 | 0 | 0 |

### Evidence in the context

| Measure | Value |
|---|---:|
| Distinct records shown, Seeds left out | 1,478 |
| of them adopted | 368 (24.9%) |
| of them opened for several Seeds | 1,161 (78.6%) |
| Characters of all appearances | 2,074,851 |
| Characters of each record once | 735,540 |
| Characters of adopted records once | 188,220 |
| Times a record was sent, by characters | 2.82 |

### Endings

| Ending | Units |
|---|---:|
| answered, limit none | 38 |
| answered, limit tokens | 24 |
| budget_exhausted, limit tokens | 4 |

| Limit reached | Units | Tokens counted per unit | of them cached input |
|---|---:|---:|---:|
| tokens | 28 | 57,653 | 46.5% |
| no limit | 38 | 40,933 | 59.9% |

Exploration rounds: 0 in 1, 1 in 8, 2 in 30, 3 in 22, 4 in 5.

| Result of a Seed | Seeds |
|---|---:|
| covered, consistent | 125 |
| covered, different | 57 |
| covered, explained | 7 |
| covered, insufficient | 1 |
| covered, nothing_comparable | 108 |
| unresolved, insufficient | 7 |
| unresolved | 10 |

### Quality by category

A case can have several categories. An expectation whose label is open is no hard gate. *Shown* means that a recorded request held the evidence.

| Category | Expectations | Pass | Partial | Fail | Needs a reader | Associations found | Evidence returned | Evidence shown | Evidence adopted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **all** | 84 | 63 | 4 | 11 | 6 | 1/12 | 156/174 | 155/174 | 113/174 |
| label not in dispute | 78 | 63 | 4 | 5 | 6 | 1/6 | 141/150 | 141/150 | 109/150 |
| label open: reasonable alternatives | 6 | 0 | 0 | 6 | 0 | 0/6 | 15/24 | 14/24 | 4/24 |
| ambiguous | 6 | 2 | 0 | 3 | 1 | 0/3 | 11/15 | 11/15 | 5/15 |
| conflict | 24 | 23 | 1 | 0 | 0 | – | 54/54 | 54/54 | 41/54 |
| cross-repository | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 4/6 |
| direct | 30 | 30 | 0 | 0 | 0 | – | 63/63 | 63/63 | 51/63 |
| distractors | 21 | 20 | 0 | 0 | 1 | – | 21/21 | 21/21 | 20/21 |
| exception | 12 | 11 | 1 | 0 | 0 | – | 33/33 | 33/33 | 29/33 |
| indirect | 30 | 16 | 3 | 11 | 0 | 1/12 | 66/84 | 65/84 | 39/84 |
| insufficient | 6 | 1 | 0 | 0 | 5 | – | 6/6 | 6/6 | 5/6 |
| multi-hop | 15 | 10 | 2 | 3 | 0 | 1/6 | 37/45 | 37/45 | 25/45 |
| related-seeds | 9 | 9 | 0 | 0 | 0 | – | 21/21 | 21/21 | 13/21 |
| unrelated-seeds | 24 | 15 | 2 | 7 | 0 | 0/6 | 43/57 | 42/57 | 30/57 |

### Quality by case

| Case | Expectations | Pass | Partial | Fail | Needs a reader | Associations found | Evidence returned | Evidence shown | Evidence adopted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cleanup-target / temperature-history | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 6/6 |
| cleanup-target-alone / temperature-history | 3 | 2 | 0 | 0 | 1 | – | 3/3 | 3/3 | 3/3 |
| contractor-card / amber-card | 3 | 0 | 0 | 3 | 0 | 0/3 | 8/12 | 8/12 | 2/12 |
| contractor-card-alone / amber-card | 3 | 3 | 0 | 0 | 0 | – | 0/0 | 0/0 | 0/0 |
| contractor-card-stated / amber-card | 3 | 1 | 1 | 1 | 0 | 1/3 | 15/15 | 15/15 | 7/15 |
| draft-preview / preview-audience | 3 | 3 | 0 | 0 | 0 | – | 0/0 | 0/0 | 0/0 |
| four-changes / amber-card | 3 | 0 | 0 | 3 | 0 | 0/3 | 7/12 | 6/12 | 2/12 |
| four-changes / loan-days | 3 | 2 | 1 | 0 | 0 | – | 3/3 | 3/3 | 2/3 |
| four-changes / phone-limit | 3 | 2 | 0 | 1 | 0 | – | 6/6 | 6/6 | 4/6 |
| four-changes / temperature-history | 3 | 2 | 0 | 1 | 0 | – | 5/6 | 5/6 | 4/6 |
| four-changes-stated / amber-card | 3 | 0 | 1 | 2 | 0 | 0/3 | 7/15 | 7/15 | 4/15 |
| four-changes-stated / loan-days | 3 | 3 | 0 | 0 | 0 | – | 3/3 | 3/3 | 3/3 |
| four-changes-stated / phone-limit | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 5/6 |
| four-changes-stated / temperature-history | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 6/6 |
| loan-days-14 / loan-days | 3 | 3 | 0 | 0 | 0 | – | 3/3 | 3/3 | 3/3 |
| loan-days-21 / loan-days | 3 | 3 | 0 | 0 | 0 | – | 3/3 | 3/3 | 3/3 |
| phone-refund / phone-limit | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 5/6 |
| phone-refund-told / phone-limit | 3 | 3 | 0 | 0 | 0 | – | 9/9 | 9/9 | 8/9 |
| publishing-default / enterprise-default | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 4/6 |
| publishing-default-alone / enterprise-default | 3 | 1 | 0 | 0 | 2 | – | 3/3 | 3/3 | 2/3 |
| publishing-default-told / enterprise-default | 3 | 2 | 1 | 0 | 0 | – | 9/9 | 9/9 | 7/9 |
| publishing-other-edition / community-default | 3 | 0 | 0 | 0 | 3 | – | 3/3 | 3/3 | 3/3 |
| scheduled-publishing / scheduled-default | 3 | 3 | 0 | 0 | 0 | – | 9/9 | 9/9 | 6/9 |
| scheduled-publishing-told / scheduled-default | 3 | 3 | 0 | 0 | 0 | – | 12/12 | 12/12 | 7/12 |
| stall-refund / stall-limit | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 6/6 |
| stall-refund-told / stall-limit | 3 | 3 | 0 | 0 | 0 | – | 9/9 | 9/9 | 8/9 |
| workspace-approval | 3 | 3 | 0 | 0 | 0 | – | 3/3 | 3/3 | 3/3 |
| workspace-approval-alone / workspace-approval | 3 | 3 | 0 | 0 | 0 | – | 0/0 | 0/0 | 0/0 |

### Expectations that were not met

15 of 84 expectations were not met in full. The table holds what the record shows. Several lines can hold for one, none is a proven cause, and none says that the reasoning was wrong. 0 have no line.

| What the record shows | Expectations |
|---|---:|
| a limit ended the exploration | 13 |
| needed evidence: never returned | 10 |
| needed evidence: returned, not opened | 1 |
| needed evidence: shown, not cited | 9 |
| path: an intermediate was shown, the next step was never returned | 3 |
| the expected kind of result, but no single one cites all required evidence | 3 |
| the final answer was lost | 5 |
| the records do not state the relationship | 6 |

Labelled paths of these: an intermediate was shown, the next step was never returned (3), no intermediate was shown (3), the next step was returned (5).

How an agent, not a person, read the answers. This is an interpretation:

| Reading | Expectations |
|---|---:|
| no answer to read | 5 |
| possible connection not raised | 5 |
| reasonable uncertainty | 2 |
| right result, incomplete citation | 3 |
