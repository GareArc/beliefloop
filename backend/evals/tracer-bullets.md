# Cognitive tracer bullets

These synthetic pilots informed the [Investigator design](../../docs/architecture.md#investigator). They predate the repository implementation. They do not certify [product acceptance](../../docs/modules.md#shared-integration-proof). Counts below are observations from external prototypes. Raw runs, model weights and executable benchmarks are outside this repository.

## What changed our design

- **Loop and judgment.** Fake fixtures exercised wiring and recovery. With 240 synthetic records and 12 structured cases, Qwen 0.5B asked every time (6/12 correct). DeepSeek Flash without thinking scored 9/12 with retrieved candidates and missed three of six questions. One rationale identified a conflict while the action said aligned. The live run never opened the first Review and fell back to proactive Teach. Check the action against a structured comparison and distinguish feedback paths.
- **Projection coverage.** On those structured cases, semantic search found 17/36 annotated context items. Reserving places for scoped policies, peer observations and linked context found 28/36 and included the deciding policy in 12/12. Only 4/12 returned all three context items. Measure retrieval separately from judgment.
- **Thinking and validation.** Flash with thinking and a larger output allowance scored 12/12 on those same inputs. On 12 additional scope, unit and exception cases, the original prompt scored 9/12, structured comparison with validation 11/12, and the tool Harness 12/12. The latter read a prepared candidate snapshot. Both thinking variants opened a Review, accepted a scripted reply, rechecked the original observation, accepted a new compliant entry and questioned a later violation. Extraction and feedback were simulated. This does not isolate a tool effect.
- **Autonomous exploration.** In a separate 10,000-record structured index, only 4/10 cases with required evidence found all of it in the first round, rising to 10/10 after exploration. Actions matched 12/12. The two insufficient-evidence cases used 93,624 of 203,401 tokens. Explicit links were generated, project filtering narrowed searches to 200 records, and clusters reproduced project boundaries. This tested navigation more than semantic discovery.
- **Natural-language budget.** With 100 companion notes and 9,900 templated distractors, ten development cases went from 7/10 to 9/10 across three versions. A frozen 15-case split passed 12/15 on first evaluation (19,909 tokens). One additional non-thinking retry for each of two invalid outputs raised this to 14/15 (21,051 tokens, maximum 2,148 per seed). That retry was a post-hoc diagnostic on the same split. A cross-language four-week versus 28-day policy remained missing. Short synthetic inputs do not test full PR extraction.

## Paired batch pilot

DeepSeek Flash planned without thinking and judged with thinking. Each observation ran alone and in a group of ten against the same 10,000-record index. Groups covered report sharing, three mixed workflows, and ten unrelated topics. Each had four expected questions, four matches and two insufficient-evidence cases. A pass required the expected action and all mandatory citations. Extra citations were not penalized. Missing output failed. These labels belong to the evaluator only.

| Group | Solo passes | Grouped passes | Solo tokens | Grouped tokens | Candidate occurrences → distinct refs |
|---|---:|---:|---:|---:|---:|
| Related | 9/10 | 10/10 | 14,022 | 5,655 | 180 → 53 |
| Mixed | 8/10 | 10/10 | 10,596 | 6,827 | 180 → 70 |
| Unrelated | 9/10 | 10/10 | 11,671 | 6,873 | 180 → 96 |

One shared plan and judgment per group reduced calls from 62 to 6 and tokens from 36,289 to 19,355 (46.7%). Estimated cost fell about 30% at the tested rate mix. In the mixed group output grew from 3,359 to 4,307 tokens, so 35.6% token savings yielded only about 5% estimated cost savings. Compare actual input and output separately.

Solo runs raised three extra questions about undecided preferences and returned one invalid result even after retry. The mixed planner invented five additional IDs. Filtering against the request kept those out of retrieval. No grouped output was missing or cited outside its own candidate list. Each composition ran once. Topics varied across groups, 9,900 distractors were templated and some materials came from prior pilots. The grouped prototype scaled output limits with batch size. It did not enforce a cumulative batch cap or demonstrate production accuracy, guaranteed cost savings or the optimal unit size.

## Distiller pilot

External snapshot prototype using the previous 10,000 synthetic records (9,900 template-based background records and 100 curated notes). Existing E5 vectors, K-means with 18 groups and seed 42, six central and fourteen diversity-selected members per group. Only IDs and text entered the writer. No topic names, sample labels, background or evaluation answers were supplied. DeepSeek Flash without thinking returned 18 Briefs, 38 claims and 254 distinct cited IDs. Every cited ID belonged to the supplied sample. Citation validity does not establish semantic support.

| Stage | Calls | Tokens | Correct action | Correct action with required citations |
|---|---:|---:|---:|---:|
| Write Briefs | 18 | 14,364 | — | — |
| Six retrieved records | 6 | 6,351 | 29/30 | 25/30 |
| Same records plus two Briefs | 6 | 12,804 | 26/30 | 24/30 |

Same 30 synthetic observations, five per call. Character TF-IDF ranked records and Briefs independently. Strict scoring requires all expected references and no out-of-pool citations. Across all Briefs, the union of citations covered every required ID for only 3 of 24 evidence-bearing observations. All three action flips were regressions. A single run cannot isolate distraction from model variance. This tests downstream judgment, not Provider extraction, incremental refresh or real-world performance. Keep [Distiller](../../docs/architecture.md#distiller) optional.
