# Results of the second new Gate 3 group

**This is not the acceptance of Gate 3, and the group did not pass.** Acceptance is a decision of the reviewer. This is the second new group. The [first one](new-group.md) had failed and was read, the product was repaired, and so only a fresh group could test the repairs. One complete repetition ran, and one repetition says nothing about variance.

The group was frozen before the run by the hash `e29067a085b72b27f4d8f184a135782d6b94b8047c84b770e2c8c95d322970bd`. Before that, a reader had judged its inputs before opening the labels: 7 of 8 states matched. The author then corrected the material of `case-2` and made every capture name its side in its own text. The same reader judged the new inputs again, now knowing the earlier labels, and all 8 states matched. The inputs are not in the repository. This page and [new-group-2.json](new-group-2.json) describe them in general terms and replace the names of the cases by numbers.

One repetition on 2026-12-25 with `deepseek-flash`, on commit `a17d288516ed38959dd386a4134429e191d36d22`, with the unchanged scorer. One setting differs from the defaults: the quiet window is 5 minutes and not 10.

**58 checks: 42 passed, 10 failed, 6 not judged. No feedback came in through a Ticket, so this run does not show the loop from a question to its answer and back.**

| State | What it is about | Passed | Failed | Not judged | How the feedback came in |
|---|---|---|---|---|---|
| Whole group | | 7 | 0 | 0 | |
| Control | the change without feedback | 4 | 0 | 0 | none, as planned |
| World A | feedback that the change follows | 8 | 1 | 2 | statement, because there was no Ticket |
| World B | feedback that the change contradicts | 7 | 2 | 2 | statement, because there was no Ticket |
| `case-1` | a difference that nobody explained | 1 | 3 | 0 | none, as planned |
| `case-2` | an observation that is missing | 4 | 0 | 0 | none, as planned |
| `case-3` | a change against confirmed feedback | 3 | 3 | 1 | statement, because there was no Ticket |
| `case-4` | a change that the feedback does not touch | 4 | 1 | 1 | statement, because there was no Ticket |
| `case-5` | a change against a written promise | 4 | 0 | 0 | none, as planned |

## Failed checks

| Checks | Recorded reason | Judgment |
|---|---|---|
| A, B, `case-3` and `case-4`: the feedback came from a resolved Ticket (4). The 6 checks that were not judged have the same cause. | The four states share the knowledge from before the feedback, and nobody was asked about the difference in it. Both roles saw the difference and judged it as covered, because a general record allows either behavior and prefers none. | **Product.** Being allowed to differ does not say why two variants differ. The label can be argued with, because the record is explicit, but the reader without the labels expected a question as well. |
| `case-1`: decision, required evidence, question to people (3) | The same difference in another state. The Skeptic judged it as covered by the same record. The Investigator had found the other variant, did not compare with it and ended as `unresolved`, because the implementation of a called function was not captured. | **Product**, for the same reason. In addition, a detail that is never captured was taken for the fact that decides. |
| B: question to people (1) | The Investigator asked in the judgment of the change and in the step after it, and the Skeptic asked too. The final review suppressed all three. Two were called a repetition of a Ticket that was published before the change and that asks the same about another program. The third was refused because the implementation of a called function is unknown. | **Product.** The open Ticket is about an older program, and its wording does not name it. One can argue that one answer would settle both. |
| `case-3`: decision, required evidence (2) | The Investigator's 18 searches and reads for the change found the half of the feedback that does not apply, and never the half that the change contradicts. It drew a conclusion without the feedback. In the two steps after it, it found that half and asked. The Skeptic asked at once, and two of its Tickets on the full evidence were published. | **Product** for the search that missed the record. Measurement for the rest: the check reads the first judgment of the Investigator alone, and people were asked. |

No failure can be put down to variance of the model, because there is no second repetition to compare with. The missing question occurred in two states and with both roles, which speaks against chance.

## Questions of the review

- **The two repairs.** No record was refused any more because it had been opened for another Seed. That had happened in 9 answers of the first new group. Here the code opened a cited record for the citing Seed 3 times, all in one answer, and that answer was accepted at the first attempt. The new doubt about cited lines without the record that was asserted from them was never raised, so this run does not show what it does.
- **World A.** The decisive Seed ended as consistent with the feedback. It cites the asserted Belief, and the feedback had been a statement and no resolution. The Skeptic left the same Seed `unresolved`, because of the implementation of a called function.
- **World B.** The Investigator's question in the judgment of the change is set against revision 1 of the asserted Belief from the feedback. It also cites revision 1 of the Belief from the change, a general record and an older program. It cites no captured source directly. No question about the change reached people.
- **Missing observation.** Nobody was asked. The Skeptic's written reason names the condition and the missing side. The Investigator's reason puts something else first, the implementation of a called function. It names the condition as the limit that cannot be applied yet, and the missing side only as a second open point. So the check passed, but only partly for the reason that the label wants.
- **Effect.** The control and A led to no Ticket. B led to none about the change either, so between the worlds the feedback changed the judgments, but not what people saw. In `case-3` it did: two Tickets rest on it, and they ask nearly the same.
- **Forbidden grounds.** The agent that ran the evaluation compared the adopted records, written reasons and Tickets with the labels after the run. None was used in any state.

## Cost

26.7 minutes, 330 calls, 2,911,380 known tokens, 0.56 USD from the balance of the account. 4 calls of the Skeptic ended with HTTP 502 and without an answer, so their usage is unknown. Two more answers were unusable, one cut off and one no JSON. In world B, one Seed of the Skeptic ended without a valid result, because its budget ran out. With every model disabled, the old judgments of 12 of 12 states resolve to identical bytes.

| Role | Calls | Unknown usage | Cached input | Uncached input | Output | Reasoning, part of the output | Total | Share |
|---|---|---|---|---|---|---|---|---|
| Investigator | 127 | 0 | 723,712 | 188,918 | 342,747 | 292,033 | 1,255,377 | 43% |
| Skeptic, discovery | 140 | 4 | 787,072 | 225,039 | 320,101 | 268,278 | 1,332,212 | 46% |
| Skeptic, final review | 50 | 0 | 134,144 | 82,329 | 53,623 | 43,887 | 270,096 | 9% |
| Providers | 13 | 0 | 14,464 | 4,177 | 35,054 | 24,940 | 53,695 | 2% |

The run was cheaper than the first new group mostly because fewer questions were raised and reviewed.

## Limits

- The author of the group is an agent of the same session as those who changed the product. The group was kept from them, but this is no outside party. The word "independent" in the JSON means no more than that.
- The causes, the reading of the written reasons and the check of the forbidden grounds are the judgment of the agent that ran the evaluation. No human has checked them.
- The feedback was given as a statement in four states. What they show about its use does not count for the feedback path.
- `case-4` is a near miss and harder than its counterpart in the first new group, so the two do not compare directly.
- The group has been read now. After a change of the product because of these results, it is regression only.
