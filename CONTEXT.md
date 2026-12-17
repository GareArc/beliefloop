# Domain language

Canonical terms for BeliefLoop. Use them exactly in code, docs and conversation. Section numbers (§) refer to [docs/product.md](docs/product.md), which holds the full rationale.

## Cognition

**Belief.** One claim the system holds or proposes about one object, along one aspect, within an explicit scope. It can be independently supported, checked, refuted, revised and combined. It is the only cognitive atom. It is not an objective fact. (§2.1)

**Four dimensions.** The natural-language semantics of a Belief: `subject` (what it is about), `aspect` (which dimension), `claim` (the assertion), `scope` (conditions, versions, time, boundaries). Unknown scope is stated, never dropped. (§2.2)

**Kind.** How a Belief was formed. A small, developer-controlled enum. Agents choose from it and never invent values. Independent of state and of truth. (§2.3)
- **Observed:** read directly from a checked source, with explicit coverage.
- **Asserted:** stated by a design doc, a person, or another trusted source.
- **Inferred:** derived from other Beliefs or sources.

**State.** How the system currently uses a Belief. Not a truth value. (§5.1)
- **Open:** candidate, unverified, or disputed. Usable only as an explicitly uncertain premise.
- **Held:** used by later judgments within its scope. Still revisable.
- **Retired:** out of current use. History stays queryable.

**Revision.** One immutable version of a Belief. A reference to an exact revision is written `B-014@2`. Records of past analysis keep the revision they used. (§2.4)

**Basis.** What a revision rests on: `source_refs`, `premise_refs` (exact Belief revisions), and a short checkable `reason`. Every reference must exist. (§2.4)

**Confidence.** A coarse support level (Low / Medium / High). Not a calibrated probability, and not the same as importance. (§2.4)

**Source (Evidence).** A raw input record: PR, diff, document, code excerpt, or feedback text, with a stable reference such as `E-021`, location, version and coverage. A Source is not a Belief. The system's interpretation of it is. (§2.5)

**Belief Space.** The logical store of all Beliefs, their revisions and their sources. The canonical record of the system's cognition, not of objective truth. Not tied to any database or memory framework. (§2.6)

## Two worlds

**Observed World.** The view of what has actually been checked, with sources and time. Only new evidence changes it. (§4.1)

**Believed World.** The view of what the organization currently understands, intends, or hypothesizes. Sources, inference and feedback change it. (§4.1)

**Compare / gap (Δ).** Finding a meaningful difference between the two views. A gap is a question for people, not a verdict. The goal is never to maximize agreement. (§4.2)

## Roles and components

**Interpreter.** Turns a Source into zero or more grounded Belief Proposals. Source-driven. Does not explore across Beliefs. (§6.2)

**Investigator.** Uses relevant Beliefs to propose inferences, comparisons and questions. Stays silent when nothing relevant is found. (§6.3)

**Belief Proposal.** A request to Propose, Reinforce, Revise or Retire a Belief. Produced by either role. Applied only by the Lifecycle Manager. (§5.2)

**Lifecycle operations.** Propose (new identity), Reinforce (new independent support, same claim and scope), Revise (claim, scope or basis changed), Retire (out of use), Keep / Wait (not enough to decide). Not a fixed state machine. (§5.1)

**Lifecycle Manager.** The single write path into Belief Space. Validates structure and references, checks the target revision, prevents silent overwrite, applies required human confirmation, writes the revision, and notifies projections. It does not decide what is objectively right. (§5.2)

**Cognitive Interface.** The single read path for both roles: `search` (bounded candidates for a task and scope) and `get` / `inspect` (an exact revision with its sources and premises). Returns canonical IDs and revisions, and separates recalled candidates from premises actually used. (§7.3)

**Memory Projection.** A derived, rebuildable read model of Belief Space: graph, vector, temporal index, or agent-memory framework. It may suggest candidates; it never holds canonical cognition. (§7.1, §7.2)

**Cluster.** A temporary grouping of related Beliefs. Means "worth checking together", not conflict, entailment or cause. (§3.2)

## Judgment and feedback

**Judgment.** What one Investigator run concludes or asks. Recorded through its Trace and any Beliefs it proposes. Not a separate cognitive entity. (§10.1)

**Trace (run record).** Written during execution: trigger sources, input sources and Beliefs, Beliefs actually used, output Beliefs, rationale summary, missing information, question, and processing state, all as exact references. Never reconstructed afterwards. (§10.2)

**Insight / Review.** A question or finding presented to a person, referencing Beliefs and a Trace. An output interaction, not a knowledge type. (§3.3, §6.4)

**Human Feedback.** A person's confirmation, explanation, correction, or "I don't know". Stored as a Source, then interpreted into Proposals. It may change the Believed World. It does not change the Observed World. (§4.3, §8.3)

**Held-out reuse experiment.** The core POC proof. Run an unseen event before and after feedback with everything else held constant, and show that the later run retrieved and used the new revision, without over-generalizing outside its scope. (§9.5, C6, C7)

## Words to avoid

- "Fact" for a Belief. Use "held Belief".
- "Gap", "Issue", "Insight" or "Risk" as stored entity types. They are Beliefs or output interactions.
- "Learning" meaning model training. In this project it means persisted Belief change that later runs use.
- "Delete" for Beliefs or Sources. Use "retire".
