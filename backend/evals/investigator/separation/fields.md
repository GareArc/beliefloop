# Who is responsible for each field of an answer

Every field that the model writes in the final answer of the Investigator, read from [answer.ts](../../../src/modules/investigation/answer.ts) at `9efdead`. The question for each is what the model *decides* there, and what it only writes down. The compact answer in [experiment-compact.ts](../../../scripts/experiment-compact.ts) follows this table. The product is unchanged.

**Classes.** *Judgment*: a decision about meaning that only the model can make. *Evidence*: an explicit choice of a record. It stays with the model, and code never makes it from a text. *Derivable*: code knows it from other fields. *Serialization*: form without content. *Redundant*: said twice. *Removable*: nothing uses it. *Uncertain*: cannot be decided from the code.

| Field | Class | Who uses it | In the compact answer |
|---|---|---|---|
| `seed` | Serialization, derivable if one Seed is asked for | Joins an entry to its Seed. A wrong one costs a repair | Kept, because a joint answer needs it |
| `comparison` | **Judgment** | Decides status, assessment and what may follow | Kept |
| `rationale` | **Judgment** | Reason of the result, argument of a question, trace | Kept |
| `evidence` of the comparison | **Evidence** | Basis of "consistent" and "explained", assessment | One list `records`, each with one role |
| `rule` | **Evidence**, a second time | Assessment "aligned", only beside "consistent" | The role `rule` in the same list. Code copies it only beside "consistent", as the contract means it |
| `unknown` | **Judgment** | Added to the reason, tells what was missing | Kept, left out if empty |
| `set_aside[].key` | **Evidence**: considered and not used | Stops a doubt about records that a comparison names and no question cites. Trace | A role that says why, in the same list |
| `set_aside[].why` | **Judgment** in free words | Trace only | The model chooses one of six reasons. Code spells out the chosen one and adds none |
| `inferences[].subject`, `aspect`, `claim`, `scope` | **Judgment** | The new Belief | Kept |
| `inferences[].confidence` | **Judgment** | The new Belief | Kept |
| `inferences[].evidence` | **Evidence** | Basis of the new Belief | Kept as a list of its own. That a record matters for the comparison does not mean that the conclusion rests on it |
| `inferences[].reason` | **Judgment**, partly redundant with `rationale` | Basis of the new Belief | Kept. The overlap is real, but they have different readers |
| `inferences[].ask`, `null` | Serialization | | Left out if there is none |
| `questions[].about` | **Evidence** | Target of the question | Kept |
| `questions[].against` | **Evidence** | Classification, the check for two sides | Kept and always required, also as null. Leaving it out would hide the decision that there is no other side |
| `questions[].evidence` | **Evidence**, redundant for `about` and `against` | Basis of the question. Code adds both sides already | Only what is needed besides them |
| `questions[].question` | **Judgment** | What a person reads | Kept |
| `questions[].reason` | **Judgment**, partly redundant with `rationale` | What a person reads | Kept |
| `delivery` | **Judgment** | When a person is told | `urgent`, always given. It has no usual value: 646 of 1,081 recorded questions of this phase and the last were "notify". Whether that many are really urgent is a question of its own |
| `topics` | **Judgment** | Filing | Not asked for in evaluations, so not studied. *Uncertain* |
| Empty lists, `null` | Serialization | | Left out |

**What this moves.** Nothing that is a judgment, and no choice of evidence. A record is written once with its role, where today it can stand in `evidence`, `rule`, `against` and `set_aside`. Two things go: free words for why something was set aside, and empty fields.

**What could still be lost.** A free reason can say more than one of six. A record has one role for a Seed, so one that is both the rule and the limit has to be one of them. Code refuses two roles and asks the model.

**Unlike `plain` of phase 0.5**, no key is read out of a sentence. A record that a text only mentions is no evidence, one that is rejected keeps its reason, and an identifier in a source that looks like a key is ignored. The [tests](../../../tests/unit/experiment-separation.test.ts) check each of these.
