# Baseline of the Investigator, 27 December 2026

What an investigation spends, on what, and how far its evidence gets, before anything is optimized. The rules of the [retrieval research](../../../../docs/retrieval-research.md) apply.

**In short.** Reasoning tokens are 73% of the cost, all input together 14%. Every direct question was found. Chains of two and three steps were found when a unit held one or two Seeds and the records state each step. In units of four and six Seeds they mostly were not, although the same Seeds mostly found them alone, at about 1.3 times the cost. That comparison is small and was added afterwards. Three of 66 final answers were cut off after they had spent the whole output allowance on reasoning. A reader found no expectation that was missed by a proven error of reasoning. Less input, fewer planning calls or a local judge would each touch a small part of this.

## What was run

| Set | Cases and runs | Files |
|---|---|---|
| Default limits | 22 cases of version 2, three runs each: 66 units, 315 Seeds | [default-limits.md](default-limits.md), [json](default-limits.json) |
| Paths | 8 cases of version 3, three runs each: 24 units, 36 Seeds | [paths.md](paths.md), [json](paths.json) |
| Smaller units | The two old cases with a stated chain again. `four-changes-stated`: one task for each of its six Seeds, three runs. `contractor-card-stated`: only the Seed that carries the change, five runs. 23 units | [smaller-units.md](smaller-units.md), [json](smaller-units.json) |
| Scale | Rank and time of the search with up to 5,000 synthetic Beliefs, no generative model | [scale.json](scale.json) |

Real model `deepseek-flash` with the default profile and limits (60,000 tokens, 10 calls, 180 s), local embeddings, code of `src/` as in `818cf38`. Off-peak hours of a Sunday. The files hold no prompt, answer or query.

- **Interrupted once.** The spending cap of this work stopped the first set after 60 of 66 runs, while three were on their way. The six missing runs were made afterwards and appear as another run 1 in the files. They were missing because of their place in the queue, not because of a result.
- **Labels.** An agent wrote them, those of version 3 before the first run. Another agent [reviewed](../label-review.md) those of version 3 and disputes one. Five expectations are therefore no hard gate. No person has confirmed any label.
- **No holdout.** Every case of this report is known to whoever works on this repository.
- **Corrected once.** The first version of this report attributed failures wrongly: it took any shown record for a step of the chain, and it called every miss with shown evidence a wrong judgment. The runs are the same, the attribution is new.

```sh
docker compose up -d --wait db && export DEEPSEEK_API_KEY=…
bun run eval:investigator run --out .inv/base --runs 3                                   # about 0.65 USD off-peak
bun run eval:investigator run --out .inv/paths --version 3 --runs 3 --only path-two-hop,path-two-hop-consistent,path-two-hop-large,path-three-hop,path-temporal,path-exception,path-exception-outside,path-cross-region   # about 0.12 USD
bun run audit:investigation --in .inv/base --out .inv/default-limits --version 3           # --reviews readings.json adds what a reader made of the misses
bun scripts/probe-retrieval-scale.ts --out .inv/scale.json --sizes 0,500,2000,5000        # no key
```

A repeat gives other numbers: the model samples, and the provider can change what stands behind the alias.

## How an investigation works today

From the Seeds that Runtime dispatches to the recorded Judgment. Grey steps are code, blue ones a generative call, green ones the search with its local embedding.

```mermaid
flowchart TD
  A[Runtime: unit of up to 10 Seeds, budget, freshness wait]:::code --> B[Open the Seeds, list the tools of this run]:::code
  B --> C[First search per Seed: subject, aspect and claim as one text]:::search
  C --> D[Open the best 2 to 5 hits per Seed]:::code
  D --> E[Planning call for all Seeds: 2 to 4 queries and up to 3 questions each]:::llm
  E --> F[Search the planned queries, open the best hits]:::search
  F --> G{Room for another round and the final answer?}:::code
  G -- yes --> H[Call with the whole conversation and all tool descriptions]:::llm
  H -- tool calls --> I[Run the tools, at most 12 per round, open up to 5 records each]:::search
  I --> G
  H -- answer --> K
  G -- no: calls, tokens, time, context or stalled --> J[Final answer in a fresh context without tools]:::llm
  J --> K[Bind what was shown, check citations, comparison and contradictions]:::code
  K -- some Seeds rejected --> L[One repair call for these Seeds]:::llm
  L --> M
  K -- all valid --> M[One result per Seed, recorded outcome and Judgment]:::code
  classDef code fill:#e5e7eb,stroke:#6b7280,color:#111827
  classDef llm fill:#bfdbfe,stroke:#1d4ed8,color:#111827
  classDef search fill:#bbf7d0,stroke:#15803d,color:#111827
```

The search itself is code. It embeds the query locally, asks the semantic and the lexical channel, fuses both by rank and adds neighbours of the five best hits. Each answer names the projection, its checkpoint and its readiness. The [final review](../../../../docs/architecture.md#skeptic-policy) of a question before publication and the comparison with open Tickets run after the investigation and are not part of these numbers.

**Already optimized.** One planning call for all Seeds, the best hits opened by code, a record shown once per conversation, limitations told once, a fresh context instead of the whole conversation after a limit, two calls reserved for the answer and its repair, repair of the rejected Seeds only, evidence bound by code instead of another call, and an unchanged prefix that the provider can cache.

**Not there.** Identical queries are searched again. The scope of a Seed is in no first query. Nothing follows a link from an opened record unless the model asks. Tool descriptions, instructions and the output schema are sent again in every round.

## Who is responsible for what

| Operation | Today | Kind of judgment | Could move to |
|---|---|---|---|
| Choosing Seeds, budget, freshness | Code in Runtime | None | Stays |
| First query per Seed | Code | None | Code, with better queries |
| Further queries | Generative plan | Rewording, and new hypotheses | Code for rewording. Hypotheses stay generative |
| Open questions per Seed | Generative plan | Global | Stays, or a fixed list as a test |
| Search, fusion, neighbours | Code and a local model | None | Stays |
| Which hits to open | Code, by rank | Local: is this about the same thing? | Code first, a local judge as a candidate |
| Which tool to use next | Generative round | Depends on goal and path | Stays, until an experiment shows otherwise |
| Following an intermediate | Generative round | Partly local | Code to expand, a local judge for priority as a candidate |
| Is this an exception to that rule? | Generative answer | Local if both texts are explicit | Local judge as a hint only. The answer stays generative |
| What the final call sees | Code | None | Code |
| Integration of evidence, ambiguity, sufficiency | Generative answer | Global | Stays |
| When to stop | The model, or a limit in code | Global | Stays. A limit stays a limit |
| Citations, exact references, contradictions | Code | None | Stays |
| Correcting a rejected result | Generative repair | Global | Stays |

## Architecture boundary audit

| Boundary | Finding | Evidence |
|---|---|---|
| Contracts and behavior | Unchanged. This change touches no file in `src/`, `contracts/`, `openapi/` or `web/` | `git diff --stat main` |
| Core free of retrieval terms | Holds. No Belief, Judgment or Ticket field names a query, rank, score or cost | [entity.test.ts](../../../tests/contract/entity.test.ts), [boundaries.test.ts](../../../tests/contract/boundaries.test.ts) |
| Harness names no projection, channel or optional capability | Holds | [investigation-generic.test.ts](../../../tests/contract/investigation-generic.test.ts) |
| Retrieval cannot write | Holds. The Harness gets a read port, and only Lifecycle commits | [boundaries.test.ts](../../../tests/contract/boundaries.test.ts) |
| Projections can be rebuilt and report readiness | Holds. Every search answer says which projection contributed at which checkpoint | [projection contract](../../../../docs/architecture.md#cognitive-read-contract) |
| A hit is no evidence | Holds. Citations are checked against exact reads of the run | [judgment.test.ts](../../../tests/contract/judgment.test.ts) |
| A limit is visible as a limit | Holds in the trace, as `limit` of `investigation.outcome`. **Weak in the result**: an answer that was given after a limit has the termination `answered`, and only the trace tells it apart | [investigator.ts](../../../src/modules/investigation/investigator.ts) |
| The audit reads and never changes a run | Holds. It reads recorded files, and nothing imports it | [audit-investigation.ts](../../../scripts/audit-investigation.ts) |

**Where the proposal and the architecture touch.** No phase of the [plan](https://github.com/GareArc/beliefloop/issues/130) needs a contract change. Three points need care:

1. A local judge must not enter the Cognitive Interface as an optional capability, because the model would then decide when it runs. It belongs behind a private port of the investigation module.
2. The Harness may expand from opened records with `search` and `get`. It may not decide “if there is a graph, use it”.
3. The product allows one shared Belief Space, so “cross-scope” means scope texts of Beliefs, not separate access areas.

## Where the tokens and the money go

Default limits, 66 units. Tokens are measured. Cost is the list price applied to them.

| Operation | Calls | Input | of it cached | Output | of it reasoning | Cost, off-peak | Share | Latency, median / P95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Planning | 66 | 126,572 | 69% | 99,756 | 66% | 6.6 ¢ | 10% | 6.5 s / 10.0 s |
| Exploration rounds | 154 | 1,436,848 | 79% | 165,627 | 78% | 14.9 ¢ | 23% | 2.3 s / 17.4 s |
| Final answer in the same conversation | 37 | 392,001 | 92% | 268,812 | 84% | 16.7 ¢ | 26% | 24.7 s / 58.2 s |
| Final answer in a fresh context | 26 | 216,897 | 36% | 311,682 | 90% | 20.8 ¢ | 32% | 53.1 s / 83.2 s |
| Final answer that was cut off | 3 | 27,618 | 53% | 64,000 | 99% | 4.0 ¢ | 6% | 74.1 s / 85.1 s |
| Repair | 5 | 34,056 | 39% | 25,850 | 82% | 1.9 ¢ | 3% | 18.5 s / 23.6 s |
| **All generation** | **291** | **2,233,992** | **75%** | **935,727** | **84%** | **64.9 ¢** | | |

There were no retries of a call. 1,270 local embeddings took 13 ms each (median) and have no price.

| Per unit, n = 66 | Mean | Median | Min | Max | SD | P95 |
|---|---:|---:|---:|---:|---:|---:|
| Generative calls | 4.4 | 4 | 2 | 6 | 0.8 | 6 |
| Input tokens | 33,848 | 35,180 | 11,174 | 47,006 | 7,758 | 44,369 |
| Output tokens | 14,178 | 12,711 | 3,472 | 33,919 | 7,765 | 28,966 |
| Reasoning tokens, part of the output | 11,889 | 10,347 | 2,040 | 32,350 | 7,502 | 25,658 |
| Cost off-peak | 0.98 ¢ | 0.86 ¢ | 0.30 ¢ | 2.28 ¢ | 0.51 ¢ | 2.00 ¢ |
| Wall time | 56.6 s | 50.3 s | 16.4 s | 135.1 s | 29.8 s | 110.9 s |
| Search time | 1.4 s | 1.3 s | 0.8 s | 2.4 s | 0.3 s | 2.0 s |

- **Output is 86.5% of the cost, uncached input 12.7%, cached input 0.8%.** Reasoning alone is 73%.
- **What could be saved at most.** 60% less input: 8% of the cost. No planning call: 10%. Final answers with half the output: about 30%. These are bounds from the prices, not results. How a change of the context changes the length of the reasoning is unknown.
- **Latency is reasoning too.** Search is 1.4 s of 56.6 s.
- **The path cases** are cheaper, 0.51 ¢ per unit with one or two Seeds, but cost more per Seed (0.34 ¢ instead of 0.21 ¢). Their shares are alike: output 82%.
- **Real pull requests.** The recorded investigation of the [Dify corpus](../../corpus/README.md), with an earlier runtime, had 45,477, 282,972 and 65,387 input tokens and 28,925, 121,712 and 23,958 output tokens for planning, judgment and repair. At the same prices output is 71% of that. Eight repairs beside ten planning calls is far more than the five beside 66 here.

## Retrieval and context

| Per unit, n = 66 | Mean | Median | P95 | Total |
|---|---:|---:|---:|---:|
| Queries | 20.2 | 20 | 26 | 1,335, of them 1,333 distinct |
| Near-duplicate queries (60% of the words shared) | 1.7 | 1 | 5 | 115 |
| Hits | 209 | 200 | 294 | 13,797 |
| Distinct candidates | 26 | 24 | 51 | 1,737 |
| Exact reads of Beliefs | 74 | 70 | 109 | 4,886, of them 3,207 repeated |
| Reads of sources | 3.3 | 2.5 | 9 | 220, none repeated |
| Records shown | 22 | 20 | 49 | 1,478, of them 25% adopted |

Queries hardly repeat, but what they return does: 87% of all hits had been returned before in the same unit. The repeated exact reads bind one record to each Seed and cost milliseconds.

**Who finds what.** Which step first returned each of the 174 pieces of labelled evidence:

| | First search | Plan | Model in a round | Nobody |
|---|---:|---:|---:|---:|
| Direct cases, 63 | 30 | 30 | 3 | 0 |
| Indirect cases, 84 | 24 | 24 | 18 | 18 |
| All, 174 | 69 | 66 | 21 | 18 |

The model asked for 502 of 1,138 steps. They were the first to return 18 of the 324 other Beliefs that a result adopted. For direct questions these rounds add almost nothing. For chains they matter, see [below](#the-same-chain).

**What the requests are made of.** Estimated from characters:

| Part of all input | Share |
|---|---:|
| Instructions | 22.9% |
| Tool descriptions | 14.3% |
| Output schema | 11.2% |
| Scope of the records | 9.8% |
| Seeds | 9.1% |
| Keys, kinds, references and other administration of records | 8.1% |
| Content of the records and source text | 7.3% |
| Plan and first hits, queries so far, hit lists | 11.1% |
| Task text, notes and the model's own calls | 6.2% |

- 48% is fixed text that has nothing to do with the case, and 7% is the content of the evidence.
- 53% of all input was already in the previous request. The provider cached 75%, because instructions are also shared between units.
- A request grows from 8,207 tokens in the first round to 9,970 in the second and about 10,700 in the third. Distinct information grows far less: each record was sent 2.8 times.
- 79% of the records were opened for several Seeds.
- The token limit counts cached input fully. In the 28 units that reached it, 47% of the counted tokens were cached.

**With more Beliefs.** Rank of labelled records for the Seed's own words, in a collection filled up with synthetic Beliefs:

| Record | 132 Beliefs | 632 | 2,132 | 5,132 |
|---|---:|---:|---:|---:|
| First step of the two-step path | 6 | 7 | 7 | 7 |
| Second step of it | 11 | 22 | 32 | 36 |
| Second step, searched from the first (oracle) | 3 | not in 50 | 18 | 16 |
| First step of the three-step path | 2 | 2 | 2 | 2 |
| Last step of it | 12 | 44 | not in 50 | not in 50 |
| Median search time | 96 ms | 118 ms | 258 ms | 334 ms |

A search from the Seed reaches the next record at any size, but not the one after it. In small collections it reaches both, so **the cases of this suite cannot show whether an optimization finds paths in a large Belief Space.** The filler shares the vocabulary of the cases on purpose. How a real collection behaves is unknown.

## Quality

| Category | Expectations | Pass | Partial | Fail | Needs a reader | Evidence returned | Evidence adopted |
|---|---:|---:|---:|---:|---:|---:|---:|
| Default limits, all | 84 | 63 | 4 | 11 | 6 | 156/174 | 113/174 |
| · direct | 30 | 30 | 0 | 0 | 0 | 63/63 | 51/63 |
| · indirect | 30 | 16 | 3 | 11 | 0 | 66/84 | 39/84 |
| · several unrelated Seeds | 24 | 15 | 2 | 7 | 0 | 43/57 | 30/57 |
| Paths, all | 24 | 20 | 1 | 3 | 0 | 48/48 | 46/48 |
| · two and three steps to a conflict | 12 | 11 | 1 | 0 | 0 | 27/27 | 27/27 |
| · controls and exceptions, where nothing is open | 9 | 6 | 0 | 3 | 0 | 15/15 | 15/15 |

Categories overlap. The generated files have every category and case.

<a id="the-same-chain"></a>

**The same chain in a group and alone.** Same records, limits and model. *Named* is an agent's reading of the reasons, *found* the structural score, which also wants every step cited:

| | Seeds per unit | Chain found | Whole chain named | Tokens per run | Cost per run | Longest unit |
|---|---:|---:|---:|---:|---:|---:|
| `contractor-card-stated`, grouped | 4 | 1 of 3 | 2 of 3 | 60,000 | 1.19 ¢ | 37 to 106 s |
| `contractor-card-stated`, only the changed Seed | 1 | 4 of 5 | 4 of 5 | 48,800 | 0.52 ¢ | 18 to 43 s |
| `four-changes-stated`, grouped | 6 | 0 of 3 | 0 of 3 | 66,000 | 1.84 ¢ | 85 to 135 s |
| `four-changes-stated`, one task per Seed | 1 | 1 of 3 | 3 of 3 | 217,300 | 2.41 ¢ | 28 to 58 s |

One task per Seed used 3.3 times the tokens and cost 1.3 times as much, because most of the additional tokens are cached. The other three changes of `four-changes-stated` were found in 9 of 9 both ways. The one structural failure alone named every step and left the Seed unresolved, because no record says whether contractors are trained. In these runs the model found the later steps in its own rounds: it was the first to return 22 of 55 pieces of labelled evidence, against 13 for the plan. Choosing the Seed that matters, as in the second row, is a help that production does not have.

**What this comparison does not show.** Two things change at once: a Seed alone has no neighbours in its context, and it has the whole limit of 60,000 tokens for itself. Which of them helps is open. Earlier runs with 150,000 tokens for a group found no more than those with 60,000, which speaks for the first. The set was also added after the results of the first one were known, for the two cases that had failed, so it raises a hypothesis and confirms none.

## Expectations that were not met

19 of 108 expectations of the first two sets were not met in full, and 3 of 17 with smaller units. This says that a run did not produce what a label expects. It does not say that the run reasoned wrongly.

**What the record shows.** Code reads this from the trace. Several lines can hold for one expectation, and none is a proven cause:

| | Default limits, 15 | Paths, 4 | Smaller units, 3 |
|---|---:|---:|---:|
| The records do not state the relationship | 6 | 0 | 0 |
| Needed evidence was never returned | 10 | 0 | 1 |
| Needed evidence was returned, but not opened | 1 | 0 | 0 |
| Needed evidence was shown, but not cited | 9 | 0 | 3 |
| All labelled evidence was cited, but the result is not the expected one | 0 | 3 | 0 |
| The expected kind of result, but no single one cites all required evidence | 3 | 1 | 2 |
| A limit ended the exploration | 13 | 1 | 2 |
| The final answer was lost | 5 | 0 | 0 |

A limit is common in units that missed something, but 28 of all 66 reached one, and the ones that missed something are also the largest. So it is a suspect and no cause.

**How far the labelled chain was followed**, for the missed expectations that have one:

| | Default limits, 11 | Paths, 1 | Smaller units, 3 |
|---|---:|---:|---:|
| No intermediate was shown | 3 | 0 | 0 |
| An intermediate was shown, the next step was never returned | 3 | 0 | 1 |
| The next step was returned | 5 | 1 | 2 |

So the search stopped at a shown intermediate in three expectations, not in nine as the first version said. In five the next step was there.

**How a reader understood the answers.** This is an interpretation. An agent that wrote neither cases, labels nor audit read all 22, with what each run had been shown. [readings.json](readings.json) has every one with its reason. No person has confirmed them:

| Reading | Default limits | Paths | Smaller units |
|---|---:|---:|---:|
| Right result, incomplete citation | 3 | 1 | 2 |
| Reasonable uncertainty | 2 | 3 | 1 |
| A possible connection was not raised | 5 | 0 | 0 |
| No answer to read | 5 | 0 | 0 |
| Semantic error | 0 | 0 | 0 |

- *No answer* is two units, not five separate events: a cut-off answer left nothing for a repair, and every Seed stayed unresolved. For three of the five all labelled evidence had been shown.
- *Not raised* is the chain that nobody states (`contractor-card`, `four-changes`). A record says that Amber opens a corridor, and the change gives contractors an amber card. The same colour suggests a connection and does not establish one. No answer claimed anything false. One named the door records and set them aside, because they “concern door access rather than printed-card colour”. In one run the door record was returned and never opened, so the model did not see it.
- *Incomplete citation.* In four of the six the answer asks the expected question. In two of these the training rule was never returned, so the strongest reason is missing from the question and not only from its evidence. One of the others covers its chain with two questions, while the score wants one that a reader understands alone. The sixth is silent as expected and does not cite the note that explains why.
- *Uncertainty.* Three questions on `path-exception` and `path-two-hop-consistent` read the records correctly. One asks about a point that the [review of the labels](../label-review.md) finds open too. Two ask which of two rules governs, which is too cautious, because the permission is for this app alone. Two others say what they did not find, one of them in words that are too strong. The last explains the whole problem and leaves the Seed unresolved, where a question would have been the better form.

Three things have to be told apart in every later comparison: raising a hypothesis that no record states, asking a fitting question about it, and supporting a conclusion. Only the last needs the whole chain in the evidence.

## What earlier runs showed, and what holds now

| Earlier finding ([PR #54](https://github.com/GareArc/beliefloop/pull/54)) | Now |
|---|---|
| Direct questions are found, 64 of 66 | Holds, 30 of 30 |
| The unstated chain is never found, 0 of 12 | Holds, 0 of 6 |
| The stated chain is found with four Seeds in 7 of 8 runs, with six in none of 4 | One of 3 and none of 3 by structure. The door question itself was asked in 5 of 6 |
| Large units stop at the token limit | Holds: 28 of 66 |
| The first step is found at rank 10 to 15 with long queries | Holds in kind: the second step of the new path stands at 11 for the Seed's own words |
| Optional capabilities show no benefit | Not measured again. The model called them 139 times |

## Opportunities, by strength of the evidence

| # | Opportunity | Evidence | Kind | Bound or risk |
|---|---|---|---|---|
| 1 | Keep the final answer from being cut off, and bound its reasoning | 3 of 66 answers lost, 64% of the cost is final answers | Setting or request, code | A shorter answer may judge worse |
| 2 | Count tokens toward the limit by what they cost | 47% of the counted tokens were cached | Code in the budget | Changes the meaning of a limit, so it needs approval. Earlier runs with 150,000 tokens found no more |
| 3 | Smaller units, or fewer Seeds per final answer | The chain was named in 7 of 8 runs alone and in 2 of 6 in a group, at 1.3 times the cost | Code in Runtime or Harness | More calls, less sharing. Few runs of two cases, and the limit per Seed changed too |
| 4 | Follow an opened record with a search by code | In 3 of 15 misses the step after a shown one was never returned, in 5 it was. The second step disappears in larger collections | Code | Fills the context. The evidence from failures is weaker than first reported |
| 5 | Better queries by code | The plan and the first search each find 38 to 40% of the labelled evidence | Code | Dropping the plan can lose its share |
| 6 | Less fixed text and fewer administrative fields | 48% and 8% of the input | Code | Saves at most a few percent of the cost, but buys rounds |
| 7 | A local judge for relevance and exceptions | Only 1 returned piece of labelled evidence was not opened. 25% of the shown records were adopted | A local judge | Nothing to rank until collections are larger. Two of the three questions about an exception have a label that is open |

Reasoning about several records together, a hypothesis that no record states, ambiguity and the decision that the evidence is enough stay with the generative model.

## What the numbers do not show

- **Estimated, not measured:** the share of each part of a request (by characters), and the cost (list price). The account of the provider went down by 0.91 USD for all paid work of this phase, against 0.89 USD at list prices for the recorded runs with a pilot of two, and without the three interrupted ones. It books in cents and with a delay, so this is a check of the order of magnitude and no invoice.
- **Not in the record:** what reasoning was spent on, and why an answer turned out as it did. A reader can only say how it reads.
- **Not in these numbers:** extraction, the final review before publication, the comparison with open Tickets and Dream.
- **Unknown:** quality in large collections, on real pull requests with labels, with other models, and on cases that nobody here has seen. Whether less context shortens the reasoning. How stable the provider's cache is under load.
- **Small numbers:** three runs per case show that runs differ, not how much. A single case needs ten or more.

**Missing instrumentation:**

1. The trace names no operation finer than planning, judgment and repair. The audit derives rounds and final answers from the shape of a request.
2. `models.yaml` has no prices, so a trace records no cost. The audit has a price list of its own with source and date.
3. A result that was given after a limit looks like any other result. Only the trace has the limit.
