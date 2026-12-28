# Results of the locked Gate 3 group

**Gate 3 is not shown.** One of three planned repetitions is complete, and it did not pass: 44 of 58 checks passed, 8 failed and 6 had no occasion. The feedback of world A and of world B did lead to different outcomes from the same start. But no world got its feedback through a Ticket, and the Investigator's own judgment in world B does not cite the feedback.

The terms, fixed before each step, are in the [README](README.md#the-locked-run). All checks, usage and database identities are in [results.json](results.json). This page describes the held-out material in general terms only.

| Repetition | Commit | State | Passed | Failed | Not judged |
|---|---|---|---|---|---|
| r1 | `5abe04b` | aborted by the provider (HTTP 402): world B and `case-real-violation` invalid | 29 | 4 | 9 |
| r2 | `5abe04b` | aborted by the provider: no evaluated state valid | 2 | 0 | 13 |
| r3 | `2b54444` | complete | 44 | 8 | 6 |
| r4, r5 | | open: not started, neither passed nor failed | | | |

`deepseek-flash` and the local embedding. The product code is the same in all of them. One setting differs from the defaults: the quiet window is 5 minutes and not 10.

## Failed checks

| Check | r1 | r3 |
|---|---|---|
| A: the feedback came from the resolution of a published Ticket | fail | fail |
| `case-unrelated-scope`: the same | fail | fail |
| B: the same | invalid | fail |
| `case-real-violation`: the same | invalid | fail |
| `case-discover`: people were asked as expected | fail | fail |
| `case-missing-observation`: decision | fail | fail |
| B: adoption | invalid | fail |
| B: decision | invalid | fail |

Not judged in r3, each for lack of a resolved Ticket: the trace of the resolved Ticket shows the reuse (A, B), and a repeated delivery changes nothing (A, B, `case-real-violation`, `case-unrelated-scope`).

## Does the feedback change the outcome?

In r3 the three worlds started from identical databases, found the same, and got the same incoming change, instructions and tools. Only the feedback differed.

| World | Investigator on the change | What people saw after the change |
|---|---|---|
| Control | no question | nothing |
| A | no question. It opened the asserted Belief and cites it in its basis. | nothing |
| B | a question. It names the rule from the feedback in its words, but its recorded basis cites only the change. | 2 Tickets, both from the Skeptic. Each rests on the asserted Belief and on the change. |

- **For an effect.** B asked people and A did not, and the evidence of both Tickets leads back to the exact asserted Belief of the feedback.
- **Against calling it shown.** The locked check looks at the Investigator's judgment of the change, and there the reference is missing. The Skeptic's Tickets do not count for it. A behaves like the control, so in A only the cited basis shows the feedback, and not the behavior. And it is one repetition, which says nothing about variance.

## Causes

- **No Ticket for the feedback (4 checks).** Two different obstacles led to it. In r1 the Investigator asked about the difference, and the final review suppressed the question as unsupported, because no recorded rule was departed from. In r3 the Investigator took the two sides for different scopes and proposed nothing, so there was nothing to review. The duplicate check took part in neither.
- **`case-discover`.** The Investigator asked as expected in both. The final review suppressed every such question, 2 in r1 and 1 in r3, for the reason above. This is the documented [review policy](../../../docs/architecture.md#skeptic-policy), and whether it stays is a decision for the owner.
- **`case-missing-observation`.** Every Seed ended as covered. What could not be established stands in the text of the results, and not in the status `unresolved`, which the check needs. Nobody was asked, which is right.
- **B, adoption and decision.** One cause for both: the missing reference described above. The code does not notice a rule that a question names without citing it.

## What passed in r3

All 7 checks of the group: the same start, search, change and instructions, no words of the evaluator in any request, 7 questions that crossed a restart without a repetition, and 12 of 12 states whose old judgments resolve to identical bytes with every model disabled. Further: every asserted Belief cites the conclusion only, the statement did not spread to an unrelated scope, a real violation still led to a Ticket, and so did a change of intent in a single product.

## Cost

r3 took 21.6 minutes and 351 calls. The balance of the account fell from 19.21 to 18.35 USD, so it cost 0.86 USD. One call failed on its way to the vendor and two answers were malformed. All three were repeated with success.

| Role | Calls | Cached input | Uncached input | Output | Reasoning, part of the output | Total | Share |
|---|---|---|---|---|---|---|---|
| Investigator | 135 | 704,768 | 204,449 | 238,079 | 186,447 | 1,147,296 | 42% |
| Skeptic, discovery | 131 | 667,264 | 236,324 | 248,454 | 200,535 | 1,152,042 | 42% |
| Skeptic, final review | 74 | 195,072 | 130,430 | 75,330 | 63,270 | 400,832 | 15% |
| Providers | 11 | 13,950 | 1,933 | 19,172 | 10,927 | 35,055 | 1% |
| All | 351 | 1,581,054 | 573,136 | 581,035 | 461,179 | 2,735,225 | |

The failed call reported no usage. r1 used 3.03 million tokens and r2 0.62 million. Their cost was not measured. The table counts an extraction that several states share once, and `results.json` counts it in every state.

## Limits

- The scorer is as it was locked. The report was given a table of failed checks and marks for invalid states after r1 was scored.
- The scores of r1 were known when the runner was made to stop at a refusal, and when the plan was reduced to r3.
- If the review policy or a prompt changes because of these results, the inputs are no longer unseen for that change.
- Dream and collection did not run.
