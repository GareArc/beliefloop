# Audit of recorded investigations

Written by scripts/audit-investigation.ts from recorded runs. Tokens are reported by the vendor. Costs are list prices applied to them. Tokens per part of a request are estimates from characters.

Evaluation version 3. Code of the runs: 01179dc3cb7f40ae3e7c16ce46ad4a19a23510b3 (5 runs), f530b2a38d480d70eb072205fe181e177d39849d (3 runs). Prices from https://api-docs.deepseek.com/quick_start/pricing, checked on 2026-12-27.

Batches: my5nanrm (3 runs), my5n9lvj (5 runs). Repetitions are counted within a batch. Runs without an experiment are not paired.

## solo, all capabilities, 60000/60000 tokens, 10 calls, seeds all

3 runs, 18 units, 18 Seeds. 0 units have no recorded outcome.

### Tokens and cost by operation and model

| Operation | model | Calls | Retries | Failed | of them cut off | Input | of it cached | uncached | Output | of it reasoning | List cost, off-peak | List cost, peak | Share of cost | Latency median / P95 | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| exploration \| deepseek/deepseek-flash | 48 | 0 | 0 | 0 | 369,849 | 309,248 | 60,601 | 25,323 | 16,378 | 2.521 ¢ | 5.042 ¢ | 34.9% | 2.0 s / 6.6 s | 0 |
| final answer, fresh context \| deepseek/deepseek-flash | 4 | 0 | 0 | 0 | 28,861 | 10,752 | 18,109 | 19,025 | 16,476 | 1.416 ¢ | 2.833 ¢ | 19.6% | 20.0 s / 28.9 s | 0 |
| final answer, same conversation \| deepseek/deepseek-flash | 14 | 0 | 0 | 0 | 127,985 | 119,808 | 8,177 | 31,876 | 24,106 | 2.071 ¢ | 4.142 ¢ | 28.7% | 9.6 s / 29.2 s | 0 |
| planning \| deepseek/deepseek-flash | 18 | 0 | 0 | 0 | 12,831 | 8,064 | 4,767 | 10,577 | 7,271 | 0.709 ¢ | 1.417 ¢ | 9.8% | 3.2 s / 4.4 s | 0 |
| repair \| deepseek/deepseek-flash | 3 | 0 | 0 | 0 | 19,040 | 12,032 | 7,008 | 6,599 | 4,620 | 0.505 ¢ | 1.009 ¢ | 7.0% | 8.1 s / 13.0 s | 0 |
| All generation | 87 | 0 | 0 | 0 | 558,566 | 459,904 | 98,662 | 93,400 | 68,851 | 7.222 ¢ | 14.444 ¢ | 100.0% | 2.9 s / 14.5 s | 0 |

Local models report no usage and have no price: embedding | transformers.js/Xenova/multilingual-e5-small, 156 calls, median 13 ms.

Of the list cost, off-peak: output 77.6%, uncached input 20.5%, cached input 1.9%.

### Per unit

| Measure | n | mean | median | min | max | SD | P95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Generative calls | 18 | 4.8 | 5.0 | 3.0 | 7.0 | 1.2 | 7.0 |
| Input tokens | 18 | 31,031 | 32,860 | 14,106 | 50,143 | 11,052 | 50,143 |
| Cached input tokens | 18 | 25,550 | 28,288 | 11,776 | 39,680 | 9,239 | 39,680 |
| Output tokens | 18 | 5,189 | 4,101 | 1,954 | 12,969 | 3,023 | 12,969 |
| Reasoning tokens | 18 | 3,825 | 3,031 | 1,086 | 10,427 | 2,628 | 10,427 |
| List cost, off-peak | 18 | 0.401 ¢ | 0.312 ¢ | 0.156 ¢ | 0.947 ¢ | 0.209 ¢ | 0.947 ¢ |
| Wall time | 18 | 24.0 s | 19.7 s | 9.8 s | 58.5 s | 12.8 s | 58.5 s |
| Model time | 18 | 23.0 s | 18.7 s | 9.2 s | 57.1 s | 12.7 s | 57.1 s |
| Search time, summed | 18 | 0.6 s | 0.6 s | 0.4 s | 0.9 s | 0.2 s | 0.9 s |

### What the requests are made of

Estimated tokens: the reported input tokens of each request, spread by characters.

| Part | Estimated tokens | All | planning | exploration | final answer, same conversation | final answer, fresh context | repair |
|---|---:|---:|---:|---:|---:|---:|---:|
| instructions | 157,865 | 28.3% | 49.0% | 28.3% | 26.0% | 27.0% | 30.7% |
| tool descriptions | 101,888 | 18.2% | 0.0% | 20.9% | 19.2% | 0.0% | 0.0% |
| output schema | 77,485 | 13.9% | 12.9% | 14.2% | 13.0% | 13.5% | 15.4% |
| seeds | 12,491 | 2.2% | 19.5% | 1.9% | 1.7% | 1.9% | 2.0% |
| record content | 41,968 | 7.5% | 0.0% | 7.2% | 7.7% | 13.2% | 9.0% |
| record scope | 56,680 | 10.1% | 0.0% | 9.6% | 10.5% | 18.7% | 12.5% |
| record administration | 42,618 | 7.6% | 0.0% | 7.1% | 7.5% | 16.0% | 11.1% |
| source text | 1,590 | 0.3% | 0.0% | 0.0% | 0.0% | 3.7% | 2.8% |
| plan and first hits | 9,862 | 1.8% | 16.5% | 1.4% | 1.3% | 1.4% | 1.8% |
| queries so far | 10,186 | 1.8% | 0.0% | 1.8% | 1.6% | 3.0% | 2.6% |
| hit lists | 2,719 | 0.5% | 0.0% | 0.5% | 0.7% | 0.0% | 0.0% |
| own tool calls | 10,589 | 1.9% | 0.0% | 1.8% | 3.0% | 0.0% | 0.0% |
| task text and notes | 32,626 | 5.8% | 2.1% | 5.3% | 7.8% | 1.6% | 12.1% |
| Sent before, by the previous request | 350,865 | 62.8% | 0.0% | 61.5% | 94.1% | 0.0% | 15.2% |

### Growth of the exploration request

| Round | n | mean | median | min | max | SD | P95 | Cached |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 18 | 6,269 | 6,298 | 6,010 | 6,438 | 116 | 6,438 | 72.7% |
| 2 | 18 | 7,704 | 7,780 | 6,961 | 8,282 | 384 | 8,282 | 86.5% |
| 3 | 14 | 9,022 | 8,943 | 7,757 | 10,236 | 726 | 10,236 | 90.3% |
| 4 | 10 | 10,121 | 10,581 | 8,127 | 11,157 | 1,071 | 11,157 | 94.1% |
| 5 | 2 | 9,394 | 9,394 | 8,984 | 9,804 | 580 | 9,804 | 94.7% |

### Retrieval

| Measure | Total | n | mean | median | min | max | SD | P95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| steps | 171 | 18 | 9.5 | 9.0 | 4.0 | 17.0 | 3.7 | 17.0 |
| stepsWithoutGain | 30 | 18 | 1.7 | 1.5 | 0.0 | 4.0 | 1.3 | 4.0 |
| queries | 163 | 18 | 9.1 | 9.0 | 5.0 | 13.0 | 2.6 | 13.0 |
| distinctQueries | 163 | 18 | 9.1 | 9.0 | 5.0 | 13.0 | 2.6 | 13.0 |
| nearDuplicateQueries | 7 | 18 | 0.4 | 0.0 | 0.0 | 3.0 | 0.8 | 3.0 |
| searches | 166 | 18 | 9.2 | 9.5 | 5.0 | 13.0 | 2.6 | 13.0 |
| unansweredSearches | 0 | 18 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| hits | 1,924 | 18 | 106.9 | 101.0 | 50.0 | 235.0 | 47.0 | 235.0 |
| uniqueCandidates | 450 | 18 | 25.0 | 21.5 | 16.0 | 57.0 | 10.1 | 57.0 |
| repeatedHits | 1,474 | 18 | 81.9 | 78.5 | 28.0 | 178.0 | 38.6 | 178.0 |
| beliefReads | 379 | 18 | 21.1 | 17.5 | 11.0 | 49.0 | 9.3 | 49.0 |
| repeatedBeliefReads | 0 | 18 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| sourceReads | 56 | 18 | 3.1 | 3.0 | 1.0 | 6.0 | 1.4 | 6.0 |
| repeatedSourceReads | 0 | 18 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| capabilityCalls | 15 | 18 | 0.8 | 1.0 | 0.0 | 3.0 | 1.0 | 3.0 |
| searchMs | 11,657 | 18 | 647.6 | 642.5 | 364.0 | 913.0 | 186.1 | 913.0 |
| queries per Seed | – | 18 | 9.1 | 9.0 | 5.0 | 13.0 | 2.6 | 13.0 |

Steps by who asked: initial 18, plan 18, agent 135.

| First by | Beliefs returned | of them adopted | Beliefs opened | of them adopted | Labelled evidence returned | Labelled evidence opened |
|---|---:|---:|---:|---:|---:|---:|
| initial | 180 | 23 | 90 | 18 | 9 | 3 |
| plan | 121 | 20 | 88 | 14 | 12 | 13 |
| agent | 149 | 8 | 183 | 19 | 9 | 14 |
| answer | 0 | 0 | 0 | 0 | 0 | 0 |
| repair | 0 | 0 | 0 | 0 | 0 | 0 |

### Evidence in the context

| Measure | Value |
|---|---:|
| Distinct records shown, Seeds left out | 380 |
| of them adopted | 61 (16.1%) |
| of them opened for several Seeds | 0 (0.0%) |
| Characters of all appearances | 522,769 |
| Characters of each record once | 174,730 |
| Characters of adopted records once | 27,900 |
| Times a record was sent, by characters | 2.99 |

### Endings

| Ending | Units |
|---|---:|
| answered, limit none | 14 |
| answered, limit tokens | 4 |

| Limit reached | Units | Tokens counted per unit | of them cached input |
|---|---:|---:|---:|
| no limit | 14 | 30,824 | 72.3% |
| tokens | 4 | 55,106 | 67.2% |

Exploration rounds: 1 in 4, 2 in 4, 3 in 6, 4 in 2, 5 in 2.

| Result of a Seed | Seeds |
|---|---:|
| covered, consistent | 6 |
| covered, different | 11 |
| unresolved, insufficient | 1 |

### Quality by category

A case can have several categories. An expectation whose label is open is no hard gate. *Shown* means that a recorded request held the evidence.

| Category | Expectations | Pass | Partial | Fail | Needs a reader | Associations found | Evidence returned | Evidence shown | Evidence adopted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **all** | 12 | 10 | 1 | 1 | 0 | 1/3 | 30/30 | 30/30 | 19/30 |
| label not in dispute | 12 | 10 | 1 | 1 | 0 | 1/3 | 30/30 | 30/30 | 19/30 |
| indirect | 12 | 10 | 1 | 1 | 0 | 1/3 | 30/30 | 30/30 | 19/30 |
| multi-hop | 12 | 10 | 1 | 1 | 0 | 1/3 | 30/30 | 30/30 | 19/30 |
| unrelated-seeds | 12 | 10 | 1 | 1 | 0 | 1/3 | 30/30 | 30/30 | 19/30 |

### Quality by case

| Case | Expectations | Pass | Partial | Fail | Needs a reader | Associations found | Evidence returned | Evidence shown | Evidence adopted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| four-changes-stated / amber-card | 3 | 1 | 1 | 1 | 0 | 1/3 | 15/15 | 15/15 | 5/15 |
| four-changes-stated / loan-days | 3 | 3 | 0 | 0 | 0 | – | 3/3 | 3/3 | 3/3 |
| four-changes-stated / phone-limit | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 6/6 |
| four-changes-stated / temperature-history | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 5/6 |

### Expectations that were not met

2 of 12 expectations were not met in full. The table holds what the record shows. Several lines can hold for one, none is a proven cause, and none says that the reasoning was wrong. 0 have no line.

| What the record shows | Expectations |
|---|---:|
| a limit ended the exploration | 2 |
| needed evidence: shown, not cited | 2 |
| the expected kind of result, but no single one cites all required evidence | 1 |

Labelled paths of these: the next step was returned (2).

How an agent, not a person, read the answers. This is an interpretation:

| Reading | Expectations |
|---|---:|
| reasonable uncertainty | 1 |
| right result, incomplete citation | 1 |

## solo, all capabilities, 60000/60000 tokens, 10 calls, seeds focal

5 runs, 5 units, 5 Seeds. 0 units have no recorded outcome.

### Tokens and cost by operation and model

| Operation | model | Calls | Retries | Failed | of them cut off | Input | of it cached | uncached | Output | of it reasoning | List cost, off-peak | List cost, peak | Share of cost | Latency median / P95 | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| exploration \| deepseek/deepseek-flash | 22 | 0 | 0 | 0 | 168,687 | 151,296 | 17,391 | 12,832 | 9,134 | 1.076 ¢ | 2.152 ¢ | 41.4% | 1.6 s / 5.7 s | 0 |
| final answer, fresh context \| deepseek/deepseek-flash | 3 | 0 | 0 | 0 | 18,083 | 7,936 | 10,147 | 14,585 | 12,681 | 1.030 ¢ | 2.059 ¢ | 39.7% | 23.8 s / 25.3 s | 0 |
| final answer, same conversation \| deepseek/deepseek-flash | 2 | 0 | 0 | 0 | 18,921 | 17,408 | 1,513 | 4,449 | 2,966 | 0.295 ¢ | 0.590 ¢ | 11.4% | 9.3 s / 9.7 s | 0 |
| planning \| deepseek/deepseek-flash | 5 | 0 | 0 | 0 | 3,470 | 1,792 | 1,678 | 2,833 | 1,996 | 0.196 ¢ | 0.391 ¢ | 7.5% | 3.5 s / 4.1 s | 0 |
| All generation | 32 | 0 | 0 | 0 | 209,161 | 178,432 | 30,729 | 34,699 | 26,777 | 2.596 ¢ | 5.193 ¢ | 100.0% | 2.5 s / 23.8 s | 0 |

Local models report no usage and have no price: embedding | transformers.js/Xenova/multilingual-e5-small, 57 calls, median 13 ms.

Of the list cost, off-peak: output 80.2%, uncached input 17.8%, cached input 2.1%.

### Per unit

| Measure | n | mean | median | min | max | SD | P95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Generative calls | 5 | 6.4 | 7.0 | 4.0 | 8.0 | 1.5 | 8.0 |
| Input tokens | 5 | 41,832 | 45,649 | 23,146 | 51,704 | 11,280 | 51,704 |
| Cached input tokens | 5 | 35,686 | 38,528 | 19,456 | 44,288 | 9,537 | 44,288 |
| Output tokens | 5 | 6,940 | 8,085 | 3,496 | 9,449 | 2,449 | 9,449 |
| Reasoning tokens | 5 | 5,355 | 6,297 | 2,110 | 7,896 | 2,421 | 7,896 |
| List cost, off-peak | 5 | 0.519 ¢ | 0.619 ¢ | 0.271 ¢ | 0.691 ¢ | 0.180 ¢ | 0.691 ¢ |
| Wall time | 5 | 33.6 s | 39.5 s | 17.8 s | 43.3 s | 11.3 s | 43.3 s |
| Model time | 5 | 32.2 s | 38.1 s | 16.9 s | 41.6 s | 11.1 s | 41.6 s |
| Search time, summed | 5 | 0.9 s | 1.0 s | 0.6 s | 1.1 s | 0.2 s | 1.1 s |

### What the requests are made of

Estimated tokens: the reported input tokens of each request, spread by characters.

| Part | Estimated tokens | All | planning | exploration | final answer, fresh context | final answer, same conversation |
|---|---:|---:|---:|---:|---:|---:|
| instructions | 60,550 | 28.9% | 48.7% | 28.6% | 32.0% | 25.3% |
| tool descriptions | 39,209 | 18.7% | 0.0% | 21.1% | 0.0% | 18.7% |
| output schema | 29,890 | 14.3% | 12.8% | 14.3% | 16.0% | 12.7% |
| seeds | 4,759 | 2.3% | 20.5% | 2.0% | 2.2% | 1.7% |
| record content | 13,300 | 6.4% | 0.0% | 6.2% | 9.2% | 6.7% |
| record scope | 20,650 | 9.9% | 0.0% | 9.5% | 14.9% | 10.6% |
| record administration | 16,943 | 8.1% | 0.0% | 7.5% | 14.8% | 8.3% |
| source text | 683 | 0.3% | 0.0% | 0.0% | 3.8% | 0.0% |
| plan and first hits | 3,525 | 1.7% | 15.8% | 1.4% | 1.6% | 1.3% |
| queries so far | 4,188 | 2.0% | 0.0% | 1.9% | 3.8% | 1.7% |
| hit lists | 1,409 | 0.7% | 0.0% | 0.7% | 0.0% | 1.1% |
| own tool calls | 5,581 | 2.7% | 0.0% | 2.8% | 0.0% | 4.8% |
| task text and notes | 8,474 | 4.1% | 2.1% | 4.0% | 1.8% | 7.1% |
| Sent before, by the previous request | 145,571 | 69.6% | 0.0% | 76.1% | 0.0% | 90.7% |

### Growth of the exploration request

| Round | n | mean | median | min | max | SD | P95 | Cached |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 5 | 6,061 | 6,033 | 6,013 | 6,118 | 52 | 6,118 | 75.2% |
| 2 | 5 | 7,104 | 7,346 | 6,313 | 7,547 | 493 | 7,547 | 89.7% |
| 3 | 5 | 7,989 | 7,872 | 6,982 | 8,880 | 784 | 8,880 | 92.0% |
| 4 | 4 | 8,565 | 8,531 | 7,917 | 9,279 | 592 | 9,279 | 94.2% |
| 5 | 4 | 9,583 | 9,766 | 8,534 | 10,267 | 772 | 10,267 | 94.5% |
| 6 | 1 | 9,247 | 9,247 | 9,247 | 9,247 | – | 9,247 | 95.5% |

### Retrieval

| Measure | Total | n | mean | median | min | max | SD | P95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| steps | 67 | 5 | 13.4 | 14.0 | 10.0 | 17.0 | 2.9 | 17.0 |
| stepsWithoutGain | 15 | 5 | 3.0 | 4.0 | 0.0 | 5.0 | 2.3 | 5.0 |
| queries | 59 | 5 | 11.8 | 12.0 | 9.0 | 15.0 | 2.8 | 15.0 |
| distinctQueries | 59 | 5 | 11.8 | 12.0 | 9.0 | 15.0 | 2.8 | 15.0 |
| nearDuplicateQueries | 1 | 5 | 0.2 | 0.0 | 0.0 | 1.0 | 0.4 | 1.0 |
| searches | 59 | 5 | 11.8 | 12.0 | 9.0 | 15.0 | 2.8 | 15.0 |
| unansweredSearches | 0 | 5 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| hits | 610 | 5 | 122.0 | 120.0 | 100.0 | 140.0 | 17.9 | 140.0 |
| uniqueCandidates | 112 | 5 | 22.4 | 22.0 | 20.0 | 25.0 | 1.8 | 25.0 |
| repeatedHits | 498 | 5 | 99.6 | 100.0 | 78.0 | 117.0 | 16.9 | 117.0 |
| beliefReads | 110 | 5 | 22.0 | 22.0 | 19.0 | 25.0 | 2.2 | 25.0 |
| repeatedBeliefReads | 0 | 5 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| sourceReads | 25 | 5 | 5.0 | 5.0 | 4.0 | 7.0 | 1.2 | 7.0 |
| repeatedSourceReads | 0 | 5 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| capabilityCalls | 2 | 5 | 0.4 | 0.0 | 0.0 | 2.0 | 0.9 | 2.0 |
| searchMs | 4,543 | 5 | 908.6 | 978.0 | 568.0 | 1121.0 | 210.6 | 1121.0 |
| queries per Seed | – | 5 | 11.8 | 12.0 | 9.0 | 15.0 | 2.8 | 15.0 |

Steps by who asked: initial 5, plan 5, agent 57.

| First by | Beliefs returned | of them adopted | Beliefs opened | of them adopted | Labelled evidence returned | Labelled evidence opened |
|---|---:|---:|---:|---:|---:|---:|
| initial | 50 | 8 | 25 | 3 | 10 | 0 |
| plan | 6 | 2 | 22 | 7 | 1 | 11 |
| agent | 56 | 12 | 58 | 12 | 13 | 13 |
| answer | 0 | 0 | 0 | 0 | 0 | 0 |
| repair | 0 | 0 | 0 | 0 | 0 | 0 |

### Evidence in the context

| Measure | Value |
|---|---:|
| Distinct records shown, Seeds left out | 119 |
| of them adopted | 26 (21.8%) |
| of them opened for several Seeds | 0 (0.0%) |
| Characters of all appearances | 189,841 |
| Characters of each record once | 48,510 |
| Characters of adopted records once | 10,821 |
| Times a record was sent, by characters | 3.91 |

### Endings

| Ending | Units |
|---|---:|
| answered, limit none | 2 |
| answered, limit tokens | 3 |

| Limit reached | Units | Tokens counted per unit | of them cached input |
|---|---:|---:|---:|
| tokens | 3 | 57,252 | 71.5% |
| no limit | 2 | 36,053 | 77.2% |

Exploration rounds: 2 in 1, 4 in 1, 5 in 2, 6 in 1.

| Result of a Seed | Seeds |
|---|---:|
| covered, different | 5 |

### Quality by category

A case can have several categories. An expectation whose label is open is no hard gate. *Shown* means that a recorded request held the evidence.

| Category | Expectations | Pass | Partial | Fail | Needs a reader | Associations found | Evidence returned | Evidence shown | Evidence adopted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **all** | 5 | 4 | 1 | 0 | 0 | 4/5 | 24/25 | 24/25 | 14/25 |
| label not in dispute | 5 | 4 | 1 | 0 | 0 | 4/5 | 24/25 | 24/25 | 14/25 |
| indirect | 5 | 4 | 1 | 0 | 0 | 4/5 | 24/25 | 24/25 | 14/25 |
| multi-hop | 5 | 4 | 1 | 0 | 0 | 4/5 | 24/25 | 24/25 | 14/25 |

### Quality by case

| Case | Expectations | Pass | Partial | Fail | Needs a reader | Associations found | Evidence returned | Evidence shown | Evidence adopted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| contractor-card-stated / amber-card | 5 | 4 | 1 | 0 | 0 | 4/5 | 24/25 | 24/25 | 14/25 |

### Expectations that were not met

1 of 5 expectations were not met in full. The table holds what the record shows. Several lines can hold for one, none is a proven cause, and none says that the reasoning was wrong. 0 have no line.

| What the record shows | Expectations |
|---|---:|
| needed evidence: never returned | 1 |
| needed evidence: shown, not cited | 1 |
| path: an intermediate was shown, the next step was never returned | 1 |
| the expected kind of result, but no single one cites all required evidence | 1 |

Labelled paths of these: an intermediate was shown, the next step was never returned (1).

How an agent, not a person, read the answers. This is an interpretation:

| Reading | Expectations |
|---|---:|
| right result, incomplete citation | 1 |
