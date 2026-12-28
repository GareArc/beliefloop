# What the final answer has to do

An audit of the code of the Investigator at `818cf38`: [prompts.ts](../../../src/modules/investigation/prompts.ts), [answer.ts](../../../src/modules/investigation/answer.ts), [evidence.ts](../../../src/modules/investigation/evidence.ts). It says who does what, not how much reasoning each part takes. A trace shows only how many reasoning tokens a call took.

## Responsibility matrix

*Local* means that the two or three records in question are enough. *Global* means that it needs all evidence of the investigation. "Cognitive" says whether moving the work would also move a decision about meaning.

| Work | Who does it today | Needs | Deterministic | Cognitive | How an error shows, and what follows |
|---|---|---|---|---|---|
| Making identifiers of results and records | Code. The model sees short keys (S1, B3, D2, F1) | Nothing | Yes | No | Cannot be wrong |
| Resolving a key to a record | Code | Key | Yes | No | An unknown key is refused, one repair |
| Exact citation: line, wording, digest | Code, from the recorded read | Key | Yes | No | Refused, one repair |
| Which records a statement rests on | **Model**, as a list beside the text | Local to the statement | No. Code can only copy keys that the text names | **Yes** | A missing citation is not seen. Code sees only that both sides of a comparison are missing |
| What was compared and not used (`set_aside`) | **Model**, up to five entries with a reason | The answer itself | Mostly | No, it changes no result | Not checked |
| One result for each Seed | Model writes, code checks | List of Seeds | The check is | No | A missing Seed is repaired once, then unresolved |
| Status and assessment of a Seed | Code, from the comparison and the outputs | The answer | Yes | No | Contradictions are refused |
| Classification of a question | Code | The two sides | Yes | No | Cannot be wrong for a valid answer |
| Fields of a new Belief: subject, aspect, claim, scope | **Model** | Local to the conclusion | No | **Yes** | Not seen by code |
| Contradictions within one answer | Code | The answer | Yes | No | Refused, one repair |
| Do two names mean the same thing? | **Model** | Local | Only for equal identifiers | Yes, if it decides. No, as a hint | A wrong match gives a false conflict. Only the reader sees it |
| Does this scope cover that case? | **Model** | Mostly local | No | Yes, if it decides | A false violation or a missed one |
| Do two records fit together? | **Model** | Local if both are explicit | No | Yes, if it decides | As above |
| Is this an exception to that rule? | **Model** | Local if explicit, global if several apply | No | Yes, if it decides | False silence, which nobody sees |
| Which records may belong together | Search, then **model** | Local for a pair | Partly: shared names, sources and references | No, as a hint | A missing link hides a path |
| Putting steps together to a path | **Model** | Global | Only over given links | Yes, if it decides | A missed or an invented path |
| Is the evidence enough? | **Model** | Global | No | **Yes** | A false answer, or needless uncertainty |
| Competing and refuting evidence | **Model** | Global | No | **Yes** | One-sided conclusion |
| A connection that no record states | **Model** | Global | No | **Yes** | Not raised |
| Is it worth a question to a person? | **Model** | Global | No | **Yes** | Noise, or a missed finding |
| Wording for a reader | **Model** | The conclusion | No | Yes | Read by a person |
| Delivery, now or on the board | **Model** | The conclusion | No | Yes | A needless notification |

## What follows

- **Little is left to remove.** Code already makes identifiers, citations, status, assessment, classification and the check of coverage. The model writes keys as lists, reasons for what it set aside, and a topic. The variant `plain` takes the lists and reasons away.
- **Four judgments are local when the texts are explicit:** same thing, scope, fit, exception. The variant `local` gives them as hints. They stay decisions of the model, because a hint can be wrong and a pair does not show whether a third record changes the answer.
- **The rest is global** and stays with the model.
- **Every Seed of a unit is judged in one answer.** The number of comparisons grows with the Seeds times the records. That is no responsibility that code could take over, but it can be divided: the variants `each` and `solo` ask for one Seed at a time.
