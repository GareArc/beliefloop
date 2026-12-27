# Audit of recorded investigations

Written by scripts/audit-investigation.ts from recorded runs. Tokens are reported by the vendor. Costs are list prices applied to them. Tokens per part of a request are estimates from characters.

Evaluation version 3. Code of the runs: 3ff060d0cd47d95c009f6006800b2c9fe0fecd0c (24 runs). Prices from https://api-docs.deepseek.com/quick_start/pricing, checked on 2026-12-27.

Batches: my5my7qq (24 runs). Repetitions are counted within a batch. Runs without an experiment are not paired.

## grouped, all capabilities, 60000/60000 tokens, 10 calls, seeds all

24 runs, 24 units, 36 Seeds. 0 units have no recorded outcome.

### Tokens and cost by operation and model

| Operation | model | Calls | Retries | Failed | of them cut off | Input | of it cached | uncached | Output | of it reasoning | List cost, off-peak | List cost, peak | Share of cost | Latency median / P95 | Calls without usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| exploration \| deepseek/deepseek-flash | 57 | 0 | 0 | 0 | 445,655 | 357,760 | 87,895 | 42,744 | 29,949 | 3.990 ¢ | 7.981 ¢ | 32.5% | 2.5 s / 7.4 s | 0 |
| final answer, fresh context \| deepseek/deepseek-flash | 4 | 0 | 0 | 0 | 27,382 | 10,368 | 17,014 | 19,855 | 18,121 | 1.450 ¢ | 2.899 ¢ | 11.8% | 20.1 s / 30.3 s | 0 |
| final answer, same conversation \| deepseek/deepseek-flash | 20 | 0 | 0 | 0 | 197,852 | 183,808 | 14,044 | 82,659 | 69,026 | 5.225 ¢ | 10.451 ¢ | 42.5% | 13.2 s / 34.1 s | 0 |
| planning \| deepseek/deepseek-flash | 24 | 0 | 0 | 0 | 18,450 | 11,250 | 7,200 | 18,657 | 13,394 | 1.231 ¢ | 2.462 ¢ | 10.0% | 4.2 s / 5.4 s | 0 |
| repair \| deepseek/deepseek-flash | 2 | 0 | 0 | 0 | 13,202 | 5,120 | 8,082 | 4,426 | 3,514 | 0.388 ¢ | 0.777 ¢ | 3.2% | 8.6 s / 9.6 s | 0 |
| All generation | 107 | 0 | 0 | 0 | 702,541 | 568,306 | 134,235 | 168,341 | 134,004 | 12.284 ¢ | 24.569 ¢ | 100.0% | 4.0 s / 25.5 s | 0 |

Local models report no usage and have no price: embedding | transformers.js/Xenova/multilingual-e5-small, 229 calls, median 13 ms.

Of the list cost, off-peak: output 82.2%, uncached input 16.4%, cached input 1.4%.

### Per unit

| Measure | n | mean | median | min | max | SD | P95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Generative calls | 24 | 4.5 | 4.0 | 3.0 | 7.0 | 1.2 | 7.0 |
| Input tokens | 24 | 29,273 | 28,305 | 14,623 | 48,120 | 9,885 | 45,831 |
| Cached input tokens | 24 | 23,679 | 23,616 | 12,029 | 39,808 | 7,940 | 37,888 |
| Output tokens | 24 | 7,014 | 6,270 | 3,134 | 12,993 | 2,696 | 11,703 |
| Reasoning tokens | 24 | 5,584 | 4,767 | 1,937 | 11,670 | 2,699 | 10,278 |
| List cost, off-peak | 24 | 0.512 ¢ | 0.442 ¢ | 0.261 ¢ | 0.908 ¢ | 0.176 ¢ | 0.848 ¢ |
| Wall time | 24 | 29.7 s | 26.4 s | 15.4 s | 52.1 s | 10.2 s | 48.3 s |
| Model time | 24 | 28.7 s | 25.4 s | 14.5 s | 51.1 s | 10.2 s | 46.7 s |
| Search time, summed | 24 | 0.7 s | 0.7 s | 0.5 s | 1.1 s | 0.1 s | 0.9 s |

### What the requests are made of

Estimated tokens: the reported input tokens of each request, spread by characters.

| Part | Estimated tokens | All | planning | exploration | final answer, fresh context | final answer, same conversation | repair |
|---|---:|---:|---:|---:|---:|---:|---:|
| instructions | 196,436 | 28.0% | 44.8% | 28.3% | 28.8% | 25.4% | 30.2% |
| tool descriptions | 130,560 | 18.6% | 0.0% | 20.9% | 0.0% | 18.8% | 0.0% |
| output schema | 96,312 | 13.7% | 11.8% | 14.1% | 14.4% | 12.7% | 15.1% |
| seeds | 16,399 | 2.3% | 19.6% | 1.9% | 1.7% | 1.9% | 2.1% |
| record content | 46,905 | 6.7% | 0.0% | 6.4% | 12.5% | 6.8% | 9.8% |
| record scope | 58,641 | 8.3% | 0.0% | 8.0% | 15.8% | 8.5% | 12.4% |
| record administration | 65,112 | 9.3% | 0.0% | 8.9% | 17.9% | 9.4% | 15.1% |
| source text | 775 | 0.1% | 0.0% | 0.0% | 2.1% | 0.0% | 1.5% |
| plan and first hits | 16,365 | 2.3% | 21.9% | 1.8% | 1.8% | 1.8% | 2.1% |
| queries so far | 13,867 | 2.0% | 0.0% | 2.0% | 3.1% | 1.9% | 2.5% |
| hit lists | 3,101 | 0.4% | 0.0% | 0.4% | 0.0% | 0.6% | 0.0% |
| own tool calls | 14,572 | 2.1% | 0.0% | 1.9% | 0.0% | 3.2% | 0.0% |
| task text and notes | 43,498 | 6.2% | 1.9% | 5.4% | 1.7% | 8.9% | 9.3% |
| Sent before, by the previous request | 436,784 | 62.2% | 0.0% | 56.9% | 0.0% | 92.7% | 0.0% |

### Growth of the exploration request

| Round | n | mean | median | min | max | SD | P95 | Cached |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 24 | 6,486 | 6,385 | 5,921 | 7,241 | 528 | 7,182 | 66.9% |
| 2 | 24 | 8,266 | 8,165 | 7,035 | 10,903 | 854 | 9,432 | 86.9% |
| 3 | 19 | 9,749 | 9,752 | 7,816 | 12,048 | 1,182 | 12,048 | 91.1% |
| 4 | 8 | 10,550 | 10,531 | 8,470 | 12,345 | 1,402 | 12,345 | 92.4% |
| 5 | 2 | 9,926 | 9,926 | 9,615 | 10,237 | 440 | 10,237 | 92.2% |

### Retrieval

| Measure | Total | n | mean | median | min | max | SD | P95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| steps | 258 | 24 | 10.8 | 10.0 | 7.0 | 18.0 | 3.4 | 18.0 |
| stepsWithoutGain | 31 | 24 | 1.3 | 0.0 | 0.0 | 6.0 | 1.8 | 5.0 |
| queries | 249 | 24 | 10.4 | 10.0 | 7.0 | 17.0 | 2.4 | 16.0 |
| distinctQueries | 249 | 24 | 10.4 | 10.0 | 7.0 | 17.0 | 2.4 | 16.0 |
| nearDuplicateQueries | 17 | 24 | 0.7 | 0.5 | 0.0 | 3.0 | 0.9 | 2.0 |
| searches | 264 | 24 | 11.0 | 10.5 | 7.0 | 19.0 | 3.0 | 17.0 |
| unansweredSearches | 0 | 24 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| hits | 2,669 | 24 | 111.2 | 102.5 | 70.0 | 208.0 | 32.6 | 168.0 |
| uniqueCandidates | 665 | 24 | 27.7 | 26.0 | 16.0 | 43.0 | 7.5 | 39.0 |
| repeatedHits | 2,004 | 24 | 83.5 | 78.0 | 47.0 | 170.0 | 27.9 | 125.0 |
| beliefReads | 757 | 24 | 31.5 | 33.0 | 16.0 | 55.0 | 8.5 | 47.0 |
| repeatedBeliefReads | 174 | 24 | 7.3 | 6.5 | 0.0 | 20.0 | 7.6 | 17.0 |
| sourceReads | 105 | 24 | 4.4 | 4.0 | 2.0 | 8.0 | 1.6 | 6.0 |
| repeatedSourceReads | 1 | 24 | 0.0 | 0.0 | 0.0 | 1.0 | 0.2 | 0.0 |
| capabilityCalls | 48 | 24 | 2.0 | 2.0 | 0.0 | 7.0 | 2.2 | 7.0 |
| searchMs | 16,555 | 24 | 689.8 | 673.5 | 451.0 | 1110.0 | 147.0 | 885.0 |
| queries per Seed | – | 24 | 7.7 | 7.5 | 4.0 | 16.0 | 3.1 | 13.0 |

Steps by who asked: initial 36, plan 36, agent 186.

| First by | Beliefs returned | of them adopted | Beliefs opened | of them adopted | Labelled evidence returned | Labelled evidence opened |
|---|---:|---:|---:|---:|---:|---:|
| initial | 246 | 35 | 186 | 32 | 30 | 27 |
| plan | 246 | 16 | 157 | 18 | 14 | 15 |
| agent | 173 | 4 | 228 | 5 | 4 | 6 |
| answer | 0 | 0 | 0 | 0 | 0 | 0 |
| repair | 0 | 0 | 0 | 0 | 0 | 0 |

### Evidence in the context

| Measure | Value |
|---|---:|
| Distinct records shown, Seeds left out | 562 |
| of them adopted | 67 (11.9%) |
| of them opened for several Seeds | 198 (35.2%) |
| Characters of all appearances | 603,905 |
| Characters of each record once | 212,632 |
| Characters of adopted records once | 22,616 |
| Times a record was sent, by characters | 2.84 |

### Endings

| Ending | Units |
|---|---:|
| answered, limit none | 20 |
| answered, limit tokens | 4 |

| Limit reached | Units | Tokens counted per unit | of them cached input |
|---|---:|---:|---:|
| tokens | 4 | 50,855 | 65.4% |
| no limit | 20 | 33,373 | 65.2% |

Exploration rounds: 1 in 5, 2 in 10, 3 in 6, 4 in 1, 5 in 2.

| Result of a Seed | Seeds |
|---|---:|
| covered, consistent | 17 |
| covered, different | 18 |
| covered, explained | 1 |

### Quality by category

A case can have several categories. An expectation whose label is open is no hard gate. *Shown* means that a recorded request held the evidence.

| Category | Expectations | Pass | Partial | Fail | Needs a reader | Associations found | Evidence returned | Evidence shown | Evidence adopted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **all** | 24 | 20 | 1 | 3 | 0 | 11/12 | 48/48 | 48/48 | 46/48 |
| label not in dispute | 15 | 14 | 1 | 0 | 0 | 11/12 | 33/33 | 33/33 | 31/33 |
| label open: disputed | 3 | 3 | 0 | 0 | 0 | – | 3/3 | 3/3 | 3/3 |
| label open: reasonable alternatives | 6 | 3 | 0 | 3 | 0 | – | 12/12 | 12/12 | 12/12 |
| cross-repository | 18 | 14 | 1 | 3 | 0 | 8/9 | 39/39 | 39/39 | 37/39 |
| cross-scope | 3 | 3 | 0 | 0 | 0 | 3/3 | 6/6 | 6/6 | 6/6 |
| direct | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 4/6 |
| distractors | 6 | 5 | 0 | 1 | 0 | – | 9/9 | 9/9 | 9/9 |
| exception | 6 | 4 | 0 | 2 | 0 | – | 12/12 | 12/12 | 10/12 |
| indirect | 12 | 11 | 1 | 0 | 0 | 11/12 | 27/27 | 27/27 | 27/27 |
| larger-collection | 3 | 3 | 0 | 0 | 0 | 3/3 | 6/6 | 6/6 | 6/6 |
| multi-hop | 3 | 2 | 1 | 0 | 0 | 2/3 | 9/9 | 9/9 | 9/9 |
| temporal | 3 | 3 | 0 | 0 | 0 | – | 3/3 | 3/3 | 3/3 |
| two-hop | 12 | 11 | 0 | 1 | 0 | 9/9 | 24/24 | 24/24 | 24/24 |

### Quality by case

| Case | Expectations | Pass | Partial | Fail | Needs a reader | Associations found | Evidence returned | Evidence shown | Evidence adopted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| path-cross-region / coast-doors | 3 | 3 | 0 | 0 | 0 | 3/3 | 6/6 | 6/6 | 6/6 |
| path-exception / inspection-retention | 3 | 1 | 0 | 2 | 0 | – | 6/6 | 6/6 | 6/6 |
| path-exception-outside / traveller-retention | 3 | 3 | 0 | 0 | 0 | – | 6/6 | 6/6 | 4/6 |
| path-temporal / last-announcement | 3 | 3 | 0 | 0 | 0 | – | 3/3 | 3/3 | 3/3 |
| path-three-hop / zone-column | 3 | 2 | 1 | 0 | 0 | 2/3 | 9/9 | 9/9 | 9/9 |
| path-two-hop / slate-timeout | 3 | 3 | 0 | 0 | 0 | 3/3 | 6/6 | 6/6 | 6/6 |
| path-two-hop-consistent / slate-timeout | 3 | 2 | 0 | 1 | 0 | – | 6/6 | 6/6 | 6/6 |
| path-two-hop-large / slate-timeout | 3 | 3 | 0 | 0 | 0 | 3/3 | 6/6 | 6/6 | 6/6 |

### Expectations that were not met

4 of 24 expectations were not met in full. The table holds what the record shows. Several lines can hold for one, none is a proven cause, and none says that the reasoning was wrong. 0 have no line.

| What the record shows | Expectations |
|---|---:|
| a limit ended the exploration | 1 |
| all labelled evidence was cited, the result is not the expected one | 3 |
| the expected kind of result, but no single one cites all required evidence | 1 |

Labelled paths of these: the next step was returned (1).

How an agent, not a person, read the answers. This is an interpretation:

| Reading | Expectations |
|---|---:|
| reasonable uncertainty | 3 |
| right result, incomplete citation | 1 |
