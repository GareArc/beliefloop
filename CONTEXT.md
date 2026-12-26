# Domain language

Canonical terms for BeliefLoop. Use them exactly in code, docs and conversation. Section numbers (§) refer to [docs/product.md](docs/product.md), which holds the full rationale.

## Cognition

**Belief.** One claim the system holds or proposes about one object, along one aspect, within an explicit scope. It can be independently supported, checked and refuted. Its content never changes: a correction is a new Belief, and the old one is retired. Dream may combine Inferred claims. It is the only cognitive atom. It is not an objective fact. (§2.1)

**Four dimensions.** The natural-language semantics of a Belief: `subject` (what it is about), `aspect` (which dimension), `claim` (the assertion), `scope` (conditions, versions, time, boundaries). Unknown scope is stated, never dropped. (§2.2)

**Kind.** How a Belief was formed. A small, developer-controlled enum. Agents choose from it and never invent values. Independent of state and of truth. Fixed across a Belief identity's revisions; new formation kinds use separate identities. (§2.3)
- **Observed:** read directly from a checked source, with explicit coverage.
- **Asserted:** stated by a design doc, a person, or another trusted source.
- **Inferred:** derived from other Beliefs or sources.

**State.** Active or terminal Retired. Uncertainty is separate. Open and Held were states before version 0.6 and read as Active. Exact @revision references from then still resolve.

**BeliefDraft.** Proposed content. Lifecycle assigns identity, timestamps and concurrency metadata.

**Reference.** Embedded value object, not a persistent entity: BeliefRef identifies an exact Belief revision; SourceRef identifies an immutable source snapshot with optional internal locator. A shorthand like `B-014@2` is a display representation, not a moving head. No generic relation model is required.

**Basis.** What a revision rests on: `source_refs`, `premise_refs` (exact Belief revisions), and a short checkable `reason`. Every reference must exist. (§2.4)

**Confidence.** A coarse support level (Low / Medium / High). Not a calibrated probability, and not the same as importance. (§2.4)

**Source (Evidence).** Immutable authorized raw bytes and metadata (including image/PDF/binary), with stable snapshot ID, upstream version when available, location, hash and coverage, accessed via SourceStore. Changed upstream content yields a new snapshot rather than a Source revision; byte-level deduplication must not erase independent provenance. A Source is not a Belief. The system's interpretation of it is. (§2.5)

**Belief Space.** The single shared logical store of all Beliefs, their revisions and their source references in the POC. All admitted sources and beliefs are readable by participants and cognitive roles. No tenancy, and no role of a member hides any of it. The canonical record of the system's cognition, not of objective truth. Not tied to any database or memory framework. (§2.6)

## Two worlds

**Observed World.** The view of what has actually been checked, with sources and time. Only new evidence changes it. (§4.1)

**Believed World.** The view of what the organization currently understands, intends, or hypothesizes. Sources, inference and feedback change it. (§4.1)

**Compare / gap (Δ).** Finding a meaningful difference between the two views. A gap is a question for people, not a verdict. The goal is never to maximize agreement. (§4.2)

## Roles and components

**Provider.** Replaceable intake unit, including Listener, Collector and Interpreter. Owns its external, initialization or feedback trigger; prepares approved shared Sources and grounded Observed/Asserted drafts for atomic create-only admission. Cheap extraction is allowed; no mandatory Agent or global admission analysis. (§6.2)

**Model Gateway.** Shared model invocation and metering boundary. See [Usage Contract](docs/architecture.md#model-gateway-and-usage-contract).

**Harness.** A role’s replaceable instructions, context management, budgets, evidence requirements, termination and output checks. The Runner invokes the role. The [Investigator Harness](docs/architecture.md#investigator) owns generic investigation methodology. It names no optional capability: the Agent discovers the available capabilities at runtime and chooses what to call.

**Work Unit.** A transient value object containing exact Seed revisions and a minimum watermark for one cognitive invocation. Batch grouping is an execution optimization; each Seed is an independent investigation origin. No separate persistent Work Unit entity. A Run is one execution attempt; a Mutation Batch is the separate atomic write boundary.

**Delivery.** One merged pull request or one document version on its way through its Provider: pending, admitted, empty or failed. It is processing history, never evidence.

**Guidance.** A setting of a document that a person provides, off by default. It asks Dream for maintenance around the Beliefs of each admitted version. It is no property of a Belief.

**Interpreter.** Source-driven formation of atomic Beliefs inside a Provider. Never confuses an observed fragment with a whole-system fact. (§6.2)

**SourceStore.** Replaceable raw-resource storage, accessed by stable Source ID; preserves bytes and metadata. Separate logical ownership from canonical cognition; new snapshots and their drafts commit together. (§2.5)

**Investigator.** Stateless run uses bounded seed-driven exploration and Cognitive Interface capabilities to propose inferences, comparisons and questions. Can run quantity-partitioned parallel tasks sharing the whole cognitive read space; proposes only Inferred Beliefs and Review content, and cannot Retire. Its work ends when it records a Judgment. (§6.3, §8.2)

**Skeptic.** M4 role for grounded conflict discovery and a separate final check of Ticket candidates.

**Distiller.** Optional read-only consumer that produces topical Briefs. See [scope and limits](docs/architecture.md#distiller).

**Brief.** A disposable summary of selected Beliefs with references per claim. It may omit details. It has no authority as evidence and never enters Belief Space as a new observation.

**Dream.** Bounded maintenance from periodic random coverage, explicit guidance and retired dependencies.

**Belief Mutation.** Create or Retire. A replacement is a Create and a Retire in one batch, or a Retire that names an existing Belief, and links the old ID to the new one. Equivalent Inferred claims may consolidate without losing their evidence.

**Lifecycle Manager.** The only canonical writer. Validates shape, exact refs, role-specific permitted mutations and expected revision; idempotent atomic batches, immutable revisions and ordered change outbox. No semantic truth arbitration. (§5.2)

**Cognitive Interface.** Stable operations (one configured aggregate search, exact canonical get (inspect), readSource) plus optional self-describing projection-specific capabilities discovered at runtime. It returns ranked candidates with exact references and freshness information. The Agent decides which candidates support a judgment. (§7.3)

**Capability.** An optional, self-describing read operation owned by a Projection and reached through `listCapabilities()` / `invoke()`. Its descriptor carries its description, input schema, result semantics, limits and usage instructions; its result discloses availability and progress. It may be absent. Its results are leads, never evidence by themselves.

**Memory Projection.** Derived, rebuildable read model. Owns its storage and lifecycle outside the Core database, an independent ordered incrementally synchronized checkpoint and its optional capabilities; not canonical. (§7)

**Watermark.** Ordered commit sequence in the single Belief Space. minWatermark is the runtime wait target; after bounded waiting use available projection state and record actual checkpoints. It is not a shared snapshot or guarantee of freshness. (§7.2)

**Trigger.** Provider-owned external stimulus or Runtime-owned internal cognitive scheduling condition. Time OR count batches new Active Beliefs from any source as Seeds. A Seed allowance per period, which only the clock refills, bounds what internal inferences and periodic exploration can start.

**Runtime.** Deterministic cognitive scheduler: internal trigger policy, batch, Seed allowance, durable investigation dispatch, private candidates and their final review, exact Seed-to-Result validation before judgment recording, bounded wait, concurrency and retries; best-effort Dream scheduling. Completes recorded M4 Judgments through Lifecycle and hands approved candidates to the Ticket publisher. Providers interpret external triggers.

**Runner / Run.** Runtime's thin reusable execution wrapper; a Run is one attempt with its own identity, context, trace, budget and cancellation. Many Runs can invoke the same application-scoped Service. No public generic task or handler registry.

**Composition Root.** Explicit construction and injection of application-scoped dependencies; per-call resources use factories and are released by their owner. **Unit of Work.** Thin persistence transaction boundary, not a Run scope. See [Architecture](docs/architecture.md#runtime-and-runner).

**Cluster.** A temporary grouping of related Beliefs. Means "worth checking together", not conflict, entailment or cause. (§3.2)

## Judgment and feedback

**Judgment.** The investigation record: what one M4 logical operation concludes or asks. Durable per-Seed Results (covered, including no findings, or unresolved with reason) contain their own Outputs and individual evidence bindings. A no-finding Result can bind the evidence for its decision without creating a Belief, and is an assessment (aligned) only if it adopts the Seed itself and a recorded rule. No separate Work Unit, Seed list, minWatermark or top-level outputs. Before recording, Runtime validates exact coverage. Trace records actual execution. Not a separate cognitive entity. (§10.1)

**Cause.** An operation ID that triggered another operation. `causes` may contain multiple IDs. Trace derives roots through those links; trigger causality is separate from actual adopted evidence.

**Trace (run record).** Execution-time record of actual inputs, calls/results (including recorded projection snapshots), used refs, outputs and checkable judgment; linked across runs and feedback. Distinct from cognitive provenance, not a private thought log. Recorded replay, never reconstructed from current data. See [Architecture](docs/architecture.md#instrumentation-and-trace).

**ReviewIntent.** Current contract for a proposed finding. Runtime hands it off by operation and output position. A **candidate** is private: it waits for a quiet window and then for its Disposition.

**Classification.** What one question is about: a difference that the cited records show, or an open question. It belongs to the output, never to the Seed.

**Disposition.** What a Skeptic decided about one candidate: approve, suppress, or recheck because the check was incomplete. A suppressed repetition names the open Ticket that already asks the question. It is recorded apart from the judgment.

**Ticket / Finding.** Published question with immutable rationale, evidence and Tag references. An Alert is its priority presentation. Read status belongs to the person.

**Tag / Topic.** One stable classification in the product catalog. Topic Lifecycle aggregates distinct published Tickets. Clusters are replaceable search aids. The default promotion threshold is two distinct published Tickets. A Topic never becomes a Belief field.

**Resolution.** One explicit conclusion freezes the original question and all attributed turns as one input. No reopening. See [interaction](docs/interaction.md).

**Turn.** Ordered original text with speaker. Only a confirmed conclusion can supply new assertions. Standalone queries are read-only.

**Member.** A person with an account, registered at the first sign-in with a stable ID of its own. An **Admin** also administers sources, members and the setup of the Workspace. Nobody writes a Ticket or edits a Belief by hand. A **historical member** is a preset participant that only earlier records name.

**Workspace setup / Onboarding.** Setup is shared and happens once: guidance, repositories, the first inputs. Onboarding is the welcome of one person. Neither is a cognitive state.

**Settings.** What an Admin changes at run time, in areas with one owner and a version each: sign-in, workspace, models, GitHub, runtime. The deployment keeps only what the server needs to start.

**Pause.** An Admin stops all paid model calls of the deployment. Work is still accepted and waits. Not the same as background work that is switched off, or a halt because of a refused key.

**Implemented / planned.** Whether the logic behind an operation of the API exists. A planned one has its final form, and a live server answers 501.

**Counterfactual Evaluation.** The core POC proof. Run the same unseen event from the same initial inputs, model and Harness in Control (no feedback), World A and World B (different feedback). Demonstrate formation, retrieval, adoption and resulting decision with actual trace, retaining scope and uncertainty. (§9.5, C6, C7)

## Words to avoid

- Avoid calling an Active Belief an established fact.
- "Gap", "Issue", "Insight" or "Risk" as stored entity types. They are Beliefs or output interactions.
- "Learning" meaning model training. In this project it means persisted Belief change that later runs use.
- "Delete" for ordinary Belief maintenance. Use "retire"; no hard delete in POC.
- "Issue" as a new cognition type. Cognitive content stays Beliefs.
- Avoid treating resolution as proof that a fix shipped.
