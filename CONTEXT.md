# Domain language

Canonical terms for BeliefLoop. Use them exactly in code, docs and conversation. Section numbers (§) refer to [docs/product.md](docs/product.md), which holds the full rationale.

## Cognition

**Belief.** One claim the system holds or proposes about one object, along one aspect, within an explicit scope. It can be independently supported, checked and refuted. Inferred claims may be revised or combined by Dream; Observed/Asserted retain their original semantics and evidence. It is the only cognitive atom. It is not an objective fact. (§2.1)

**Four dimensions.** The natural-language semantics of a Belief: `subject` (what it is about), `aspect` (which dimension), `claim` (the assertion), `scope` (conditions, versions, time, boundaries). Unknown scope is stated, never dropped. (§2.2)

**Kind.** How a Belief was formed. A small, developer-controlled enum. Agents choose from it and never invent values. Independent of state and of truth. Fixed across a Belief identity's revisions; new formation kinds use separate identities. (§2.3)
- **Observed:** read directly from a checked source, with explicit coverage.
- **Asserted:** stated by a design doc, a person, or another trusted source.
- **Inferred:** derived from other Beliefs or sources.

**State.** How the system currently uses a Belief. Not a truth value. (§5.1)
- **Open:** candidate, unverified, or disputed. Usable only as an explicitly uncertain premise.
- **Held:** used by later judgments within its scope. Still revisable.
- **Retired:** out of current use. History stays queryable.

**Revision.** One immutable version of a Belief. A reference to an exact revision is written `B-014@2`. Records of past analysis keep the revision they used. (§2.4)

**BeliefDraft.** The derived input shape for a proposed Belief, omitting system-assigned ID, revision and recorded time. It is Open or Held, never Retired. Not a second cognitive model; only Lifecycle commits it.

**Reference.** Embedded value object, not a persistent entity: BeliefRef identifies an exact Belief revision; SourceRef identifies an immutable source snapshot with optional internal locator. A shorthand like `B-014@2` is a display representation, not a moving head. No generic relation model is required.

**Basis.** What a revision rests on: `source_refs`, `premise_refs` (exact Belief revisions), and a short checkable `reason`. Every reference must exist. (§2.4)

**Confidence.** A coarse support level (Low / Medium / High). Not a calibrated probability, and not the same as importance. (§2.4)

**Source (Evidence).** Immutable authorized raw bytes and metadata (including image/PDF/binary), with stable snapshot ID, upstream version when available, location, hash and coverage, accessed via SourceStore. Changed upstream content yields a new snapshot rather than a Source revision; byte-level deduplication must not erase independent provenance. A Source is not a Belief. The system's interpretation of it is. (§2.5)

**Belief Space.** The single shared logical store of all Beliefs, their revisions and their source references in the POC. All admitted sources and beliefs are readable by participants and cognitive roles. No tenancy or user access-control model. The canonical record of the system's cognition, not of objective truth. Not tied to any database or memory framework. (§2.6)

## Two worlds

**Observed World.** The view of what has actually been checked, with sources and time. Only new evidence changes it. (§4.1)

**Believed World.** The view of what the organization currently understands, intends, or hypothesizes. Sources, inference and feedback change it. (§4.1)

**Compare / gap (Δ).** Finding a meaningful difference between the two views. A gap is a question for people, not a verdict. The goal is never to maximize agreement. (§4.2)

## Roles and components

**Provider.** Replaceable intake unit, including Listener, Collector and Interpreter. Owns its external, initialization or feedback trigger; prepares approved shared Sources and grounded Observed/Asserted drafts for atomic create-only admission. Cheap extraction is allowed; no mandatory Agent or global admission analysis. (§6.2)

**Model Gateway.** Shared model invocation and metering boundary. See [Usage Contract](docs/architecture.md#model-gateway-and-usage-contract).

**Harness.** A role’s replaceable instructions, context management, budgets, evidence requirements, termination and output checks. The Runner invokes the role. The [Investigator Harness](docs/architecture.md#investigator) owns generic investigation methodology. It names no optional capability: the Agent discovers the available capabilities at runtime and chooses what to call.

**Work Unit.** A transient value object containing exact Seed revisions and a minimum watermark for one cognitive invocation. Batch grouping is an execution optimization; each Seed is an independent investigation origin. No separate persistent Work Unit entity. A Run is one execution attempt; a Mutation Batch is the separate atomic write boundary.

**Interpreter.** Source-driven formation of atomic Beliefs inside a Provider. Never confuses an observed fragment with a whole-system fact. (§6.2)

**SourceStore.** Replaceable raw-resource storage, accessed by stable Source ID; preserves bytes and metadata. Separate logical ownership from canonical cognition; new snapshots and their drafts commit together. (§2.5)

**Investigator.** Stateless run uses bounded seed-driven exploration and Cognitive Interface capabilities to propose inferences, comparisons and questions. Can run quantity-partitioned parallel tasks sharing the whole cognitive read space; proposes only Inferred Beliefs and Review content, and cannot Revise or Retire. Its work ends when it records a Judgment. (§6.3, §8.2)

**Skeptic.** Optional M4 Harness, off by default. Samples existing Observed and Asserted Beliefs independently of new changes. May ask a grounded question as a feed-only Alert, or abstain. Any new Open Inferred Belief must be paired with a question targeting it. See [policy](docs/architecture.md#optional-skeptic-policy).

**Distiller.** Optional read-only consumer that produces topical Briefs. See [scope and limits](docs/architecture.md#distiller).

**Brief.** A disposable summary of selected Beliefs with references per claim. It may omit details. It has no authority as evidence and never enters Belief Space as a new observation.

**Dream.** Asynchronous, incremental cognitive consolidation: best-effort timer/manual maintenance of bounded changed neighborhoods via independently replaceable Deduplicator, Curator and Synthesizer strategies; sole role that maintains existing beliefs; only Inferred can be revised or semantically merged. Observed/Asserted remain immutable historical claims and may be retired on supported supersession. (§8.4)

**Belief Mutation.** Create, Revise, Retire; Reinforce is a Revise, Merge a batch of operations (both limited to Inferred under Dream), Keep no operation. Producers request batches; only Lifecycle Manager commits. (§5)

**Lifecycle Manager.** The only canonical writer. Validates shape, exact refs, role-specific permitted mutations and expected revision; idempotent atomic batches, immutable revisions and ordered change outbox. No semantic truth arbitration. (§5.2)

**Cognitive Interface.** Stable operations (one configured aggregate search, exact canonical get (inspect), readSource) plus optional self-describing projection-specific capabilities discovered at runtime. It returns ranked candidates with exact references and freshness information. The Agent decides which candidates support a judgment. (§7.3)

**Capability.** An optional, self-describing read operation owned by a Projection and reached through `listCapabilities()` / `invoke()`. Its descriptor carries its description, input schema, result semantics, limits and usage instructions; its result discloses availability and progress. It may be absent. Its results are leads, never evidence by themselves.

**Memory Projection.** Derived, rebuildable read model. Owns its storage and lifecycle outside the Core database, an independent ordered incrementally synchronized checkpoint and its optional capabilities; not canonical. (§7)

**Watermark.** Ordered commit sequence in the single Belief Space. minWatermark is the runtime wait target; after bounded waiting use available projection state and record actual checkpoints. It is not a shared snapshot or guarantee of freshness. (§7.2)

**Trigger.** Provider-owned external stimulus or Runtime-owned internal cognitive scheduling condition. Time OR count batches eligible external commit seeds. Internal writes synchronize projections, not unconditionally recurse.

**Runtime.** Deterministic cognitive scheduler: internal trigger policy, batch, durable external investigation dispatch, exact Seed-to-Result validation before judgment recording, bounded wait, concurrency and retries; best-effort Dream scheduling. Completes recorded M4 Judgments through Lifecycle and the Review Desk. Providers interpret external triggers.

**Runner / Run.** Runtime's thin reusable execution wrapper; a Run is one attempt with its own identity, context, trace, budget and cancellation. Many Runs can invoke the same application-scoped Service. No public generic task or handler registry.

**Composition Root.** Explicit construction and injection of application-scoped dependencies; per-call resources use factories and are released by their owner. **Unit of Work.** Thin persistence transaction boundary, not a Run scope. See [Architecture](docs/architecture.md#runtime-and-runner).

**Cluster.** A temporary grouping of related Beliefs. Means "worth checking together", not conflict, entailment or cause. (§3.2)

## Judgment and feedback

**Judgment.** The investigation record: what one M4 logical operation concludes or asks. Durable per-Seed Results (covered, including no findings, or unresolved with reason) contain their own Outputs and individual evidence bindings. A no-finding Result can bind the evidence for its decision without creating a Belief. No separate Work Unit, Seed list, minWatermark or top-level outputs. Before recording, Runtime validates exact coverage. Trace records actual execution. Not a separate cognitive entity. (§10.1)

**Cause.** An operation ID that triggered another operation. `causes` may contain multiple IDs. Trace derives roots through those links; trigger causality is separate from actual adopted evidence.

**Trace (run record).** Execution-time record of actual inputs, calls/results (including recorded projection snapshots), used refs, outputs and checkable judgment; linked across runs and feedback. Distinct from cognitive provenance, not a private thought log. Recorded replay, never reconstructed from current data. See [Architecture](docs/architecture.md#instrumentation-and-trace).

**Review.** The output of a Judgment that something deserves human attention: a question or finding with its reason, exact Belief revision and evidence. It holds for the moment of the judgment. It is not a Belief, not a ticket, and is never changed or withdrawn. (§3.3, §8.3)

**Alert.** A Review as people see it, with its investigation time and evidence; not a separate stored entity. Every Alert is in the searchable feed (feed-only), and a few also notify a person (notified). People can inspect it, follow its references, reference it from a Conversation and mark it read or unread, which is personal presentation state. (§8.3)

**Conversation.** Independent human interaction capability inside M6. It can reference any number of Alerts and Beliefs, or none. It reads through existing capabilities and never writes cognition. (§8.3)

**Ask / Teach.** What a person does in a Conversation. Ask is a read-only question with a cited answer. Teach gives new knowledge, with or without an Alert, and takes effect only as a feedback submission. See [Human interaction](docs/architecture.md#human-interaction).

**Turn.** One attributed, ordered message in a Conversation or HumanSignal: a speaker and the original text. (§8.3)

**Feedback submission.** The complete typed transcript that a person explicitly confirms, sent once as one immutable HumanSignal through the Human Provider: the original question and other referenced context, the attributed Turns in order, and the final Turn by the confirming person. The Human Provider captures it as a Source. Only claims that the final Turn states or confirms become scoped Asserted Beliefs; earlier Turns are context. It changes neither observations nor the referenced Alerts. (§4.3, §8.3)

**Counterfactual Evaluation.** The core POC proof. Run the same unseen event from the same initial inputs, model and Harness in Control (no feedback), World A and World B (different feedback). Demonstrate formation, retrieval, adoption and resulting decision with actual trace, retaining scope and uncertainty. (§9.5, C6, C7)

## Words to avoid

- "Fact" for a Belief. Use "held Belief".
- "Gap", "Issue", "Insight" or "Risk" as stored entity types. They are Beliefs or output interactions.
- "Learning" meaning model training. In this project it means persisted Belief change that later runs use.
- "Delete" for ordinary Belief maintenance. Use "retire"; no hard delete in POC.
- "Issue" as a new cognition type. Cognitive content stays Beliefs.
- "Ticket", "Review Request" or "Board", and "reply to", "resolve" or "dismiss" for an Alert. That workflow is retired. Contracts still carry some of its names; see [contract gaps](docs/architecture.md#contract-gaps-for-t11).
