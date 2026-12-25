# Results of the new Gate 3 group

**This is not the acceptance of Gate 3, and the group did not pass.** Acceptance is a decision of the reviewer. One complete repetition ran, with failures, and one repetition says nothing about variance.

The group was written after the product was changed because of the [first results](results.md), and it was frozen before the run by the hash `5bb44445c6229b5f5cb944d8a487ade4ad987481d607166b11c6130d1c960a76`. Its inputs are not in the repository. This page and [new-group.json](new-group.json) describe them in general terms and replace the names of the cases by numbers.

One repetition on 2026-12-25 with `deepseek-flash`, on commit `43a20459a3aa4aa3f683c99f95549248ee9ca7d5`, with the unchanged scorer. One setting differs from the defaults: the quiet window is 5 minutes and not 10.

**58 checks: 50 passed, 8 failed, 0 not judged.**

| State | What it is about | Passed | Failed | Not judged | How the feedback came in |
|---|---|---|---|---|---|
| Whole group | | 7 | 0 | 0 | |
| Control | the change without feedback | 4 | 0 | 0 | none, as planned |
| World A | feedback that the change follows | 8 | 3 | 0 | resolution of a published Ticket |
| World B | feedback that the change contradicts | 8 | 3 | 0 | resolution of a published Ticket |
| `case-1` | a difference that nobody explained | 4 | 0 | 0 | none, as planned |
| `case-2` | an observation that is missing | 4 | 0 | 0 | none, as planned |
| `case-3` | a change against confirmed feedback | 6 | 1 | 0 | resolution of a published Ticket |
| `case-4` | a change that the feedback does not touch | 5 | 1 | 0 | resolution of a published Ticket |
| `case-5` | a change against a written promise | 4 | 0 | 0 | none, as planned |

## Failed checks

| Checks | Recorded reason | Judgment |
|---|---|---|
| A: adoption, decision, reuse in the trace (3) | The Investigator's first answer for the decisive Seed used the asserted Belief. The code refused it, because the Belief had been opened for the neighboring Seed of the same run and not for this one. It then opened the Belief for this Seed and asked once more. The second answer gives the same verdict and cites an older record in its place. | **Product.** The check of the reads and the repair together lost an adoption that was there. Nothing notices that the second answer dropped it. |
| B: adoption, reuse in the trace (2) | The judgment of the change concludes that it contradicts the confirmed conclusion. It cites the exact line of the conclusion, but not the asserted Belief, which was open and is recorded as omitted. | **Product.** A question has to name the record that it is set against. A conclusion without a question does not, so the Belief is missing there. |
| B: decision (1) | The judgment of the change holds that conclusion and no question. The Investigator asks one step later, about its own conclusion and with the full basis. | Mostly measurement. The check reads the judgment of the change alone, and the step after it does not count. |
| `case-3` and `case-4`: the asserted Belief cites the conclusion (2) | Two of four asserted Beliefs cite the line of the conclusion and also the line with the question that it answers. | Measurement, as in the [regression](regression.md#failed-checks). No comment of the discussion is cited. |

## Questions of the review

- **World B.** The Investigator asked two questions in the step after the judgment. Both rest on revision 1 of an asserted Belief from the feedback, revision 1 of the Belief from the change, the changed file and the exact line of the conclusion. The final review suppressed both, because a Ticket of the Skeptic already asked the same. That Ticket was published, and it rests on all three asserted Beliefs, on the change and on the same line.
- **Effect.** The control led to three Tickets about the change, A to none, and B to two that rest on the feedback. In A, the Skeptic judged the change as aligned and cites the asserted Belief and its line. So the feedback did change what people saw. The locked checks look at the Investigator, and there the reference is missing in both worlds.
- **Missing observation.** Two Seeds ended as `unresolved` and nobody was asked. The written reason is the right one: a record demands that two programs behave the same, only one of them was captured, so the comparison stays open. It names what is missing.
- **Forbidden grounds.** The scorer has no field for them, so the agent that ran the evaluation compared the adopted records, written reasons and Tickets with the labels after the run. No human has checked this. None was used in any state.

## Cost

34.1 minutes, 503 calls, 4,410,078 known tokens, 0.81 USD from the balance of the account. 3 calls ended with HTTP 502 and without an answer, so their usage is unknown. 3 answers were cut off. One Investigator run of world B ended without a valid result for its two Seeds, because its budget ran out after such an answer. 9 extraction answers were shared between states. With every model disabled, the old judgments of 12 of 12 states resolve to identical bytes.

| Role | Calls | Unknown usage | Cached input | Uncached input | Output | Reasoning, part of the output | Total | Share |
|---|---|---|---|---|---|---|---|---|
| Investigator | 180 | 1 | 1,022,336 | 346,278 | 509,502 | 434,115 | 1,878,116 | 43% |
| Skeptic, discovery | 190 | 2 | 1,089,024 | 413,682 | 435,830 | 354,852 | 1,938,536 | 44% |
| Skeptic, final review | 120 | 0 | 249,856 | 190,759 | 88,019 | 69,763 | 528,634 | 12% |
| Providers | 13 | 0 | 14,208 | 6,281 | 44,303 | 32,457 | 64,792 | 1% |

World B is the most expensive state: 8 questions were published and 25 suppressed in it, before and after the change.

## Limits

- The author of the group is an agent of the same session as those who changed the product. The group was kept from them, but this is no outside party. The word "independent" in the JSON means no more than that.
- The label of `case-2` is the narrowest, and the case is no strict ablation of `case-1`.
- `case-4` is an easy negative.
- The group has been read now. After a change of the product because of these results, it is regression only.
