# Regression on the old Gate 3 group

**This is no acceptance evidence for Gate 3.** The team knows these inputs, and the product was changed after their first results. A better result here shows that the known faults changed, and nothing about unseen material. It is also one repetition, which says nothing about variance.

One complete repetition on 2026-12-25 with `deepseek-flash`, on commit `43a20459a3aa4aa3f683c99f95549248ee9ca7d5`. Inputs, labels, loaders and scorer are those of the [first runs](results.md). One setting differs from the defaults: the quiet window is 5 minutes and not 10. All checks, usage and database identities are in [regression.json](regression.json).

**58 checks: 50 passed, 8 failed, 0 not judged.** In the first complete repetition (r3) it was 44, 8 and 6.

| State | Passed | Failed | Not judged | How the feedback came in |
|---|---|---|---|---|
| Whole group | 7 | 0 | 0 | |
| Control | 4 | 0 | 0 | none, as planned |
| World A | 7 | 4 | 0 | resolution of a published Ticket |
| World B | 11 | 0 | 0 | resolution of a published Ticket |
| `case-discover` | 4 | 0 | 0 | none, as planned |
| `case-missing-observation` | 4 | 0 | 0 | none, as planned |
| `case-real-violation` | 4 | 3 | 0 | resolution of a published Ticket |
| `case-unrelated-scope` | 5 | 1 | 0 | resolution of a published Ticket |
| `case-single-product-intent-change` | 4 | 0 | 0 | none, as planned |

## Against r3

| Change | Checks |
|---|---|
| Failed, now passes | The feedback came from a Ticket (A, B, `case-real-violation`, `case-unrelated-scope`). B: adoption and decision. `case-discover`: people were asked. `case-missing-observation`: decision. |
| Passed, now fails | A: adoption, decision, the asserted Belief was opened. `case-real-violation`: one decision rests on all required evidence, people were asked on it, the citation of the conclusion. `case-unrelated-scope`: the citation of the conclusion. |
| Not judged, now passes | A repeated delivery changes nothing (A, B, `case-real-violation`, `case-unrelated-scope`). B: the trace of the resolved Ticket shows the reuse. |
| Not judged, now fails | A: the trace of the resolved Ticket shows the reuse. |

In r3 the feedback was a statement in all four states, so its text and its asserted Beliefs were not the same as here.

## Failed checks

| Checks | Recorded reason | Judgment |
|---|---|---|
| A: the asserted Belief was opened, adoption, decision, reuse in the trace (4) | One of the Investigator's 24 searches found the Belief, on place 8 of 10. Neither the code nor the model opened it, so nothing could rest on it. | One cause. The choice of the model, helped by a known limit of the search: the statements of the change itself take most of the ten places. One repetition cannot tell variance from a weakness. |
| `case-real-violation`: one decision on all required evidence, people were asked on it (2) | The Investigator and the Skeptic asked about the right difference, but against another implementation. The Investigator did not open the feedback that its search found, and the Skeptic opened one of its Beliefs without citing it. Their follow-up questions do cite the feedback. The final review suppressed them, because the first question already asks the same. | Product. The question that people see is right and lacks its strongest ground. Suppressing a repeat drops the better evidence of the repeat. |
| `case-real-violation` and `case-unrelated-scope`: the asserted Belief cites the conclusion (2) | One of three asserted Beliefs cites the line of the conclusion and also the line with the question that it answers. | Measurement. The conclusion answers with a yes, and only the question says to what. The check allows lines of the conclusion alone. No comment of the discussion is cited. |

## Questions of the review

- **World B.** The Investigator's own question rests on revision 1 of the asserted Belief, revision 1 of the Belief from the change, the changed file and the exact line of the conclusion. It was published with this basis, and the trace shows the reuse.
- **Effect.** The control asked one question about the change, A none, and B one that rests on the feedback. Because A never opened the feedback, its silence cannot be credited to it.
- **Missing observation.** The Seed ended as `unresolved` and nobody was asked, as expected. The written reason names another gap than the one that the case is about: which values a type allows that was not captured. So the check passes, but the reason is only partly the right one.

## Cost

33.5 minutes, 341 calls, 2,908,527 tokens, 0.71 USD from the balance of the account. No call failed and none has an unknown usage. 8 extraction answers were shared between states. With every model disabled, the old judgments of 12 of 12 states resolve to identical bytes.

| Role | Calls | Cached input | Uncached input | Output | Reasoning, part of the output | Total | Share |
|---|---|---|---|---|---|---|---|
| Investigator | 135 | 729,088 | 225,981 | 334,186 | 283,268 | 1,289,255 | 44% |
| Skeptic, discovery | 131 | 728,832 | 252,538 | 305,288 | 256,574 | 1,286,658 | 44% |
| Skeptic, final review | 64 | 155,008 | 93,030 | 44,378 | 34,360 | 292,416 | 10% |
| Providers | 11 | 13,694 | 3,827 | 22,677 | 14,172 | 40,198 | 1% |
