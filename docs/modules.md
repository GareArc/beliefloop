# Module responsibilities and acceptance

POC design targets, not implementation status. M1–M8 identify responsibility boundaries in one modular monolith. They imply neither staffing nor deployment units. [Architecture](architecture.md) owns the contracts. [Product §11.3](product.md) owns C1–C16. The checks below show how to demonstrate those outcomes.

## Parallel development

Agree on shared schemas, a sanitized scenario and contract-compatible test doubles first. Consumers can then start all eight slices independently. Replace doubles one boundary at a time. Keep one implementation of each public capability.

| Module | Start independently with | First real integration |
|---|---|---|
| [M1 Cognitive Core](#m1-cognitive-core) | PostgreSQL, binary capture and competing writers | M2 admission and M3 ordered replay |
| [M2 Ingestion](#m2-ingestion) | Recorded PR, document and human feedback, fake Gateway and Lifecycle | M1 writes, M7 model calls, M6 feedback submissions |
| [M3 Memory & Read](#m3-memory-and-read) | Snapshot and commit stream, delayed test index | M1 history and M4 retrieval |
| [M4 Investigator](#m4-investigator) | Fixture reads, real model, recording writer | M3 search, M8 trace; M7 completes through M1 commit and M6 Review |
| [M5 Dream](#m5-dream) | Dirty refs, scoped duplicates and replacements | M7 timer, M3 reads and M1 writes |
| [M6 Interaction](#m6-interaction) | Stub Reviews, evidence tree and a fake feedback intake | M4 Reviews, M8 evidence, M2 admission, M3 reads |
| [M7 Platform](#m7-platform) | Fake clock, fake services and a failing model | Real dispatch from M1, M4 and M5 execution |
| [M8 Trace](#m8-trace) | Interleaved run events and historical refs | Instrument M7 calls and M3 reads, link M1 commits to M6 |

Every module must run independently through the same public service entry used by the application. Supply a repeatable fixture, contract tests, a failure case and evidence from a real integration. Record the command, observed output and limitations. Label mocks and replay. A module demo alone cannot establish product acceptance.

## M1 Cognitive Core

**Own** Belief Space, Lifecycle Manager, SourceStore, canonical persistence, migrations and Unit of Work. Producers propose mutations. Only M1 writes canonical data. M1 does not decide product intent. **C1, C2, C5, C10, C13.**

- Round-trip all three kinds and arbitrary captured bytes. Reject missing, invalid and cyclic evidence. Exercise the role matrix: Provider creates Observed/Asserted, Investigator creates Inferred only, Dream revises Inferred and retires supported superseded beliefs. Reject Observed/Asserted revise and Investigator edits; fetch original exact refs and bytes.
- Inject failure after capture and after a revision. Verify no orphan, head advance, deduplication entry or log change. Successful batches return one ordered commit.
- Race two edits against one head. One wins and one reports conflict. A changed historical premise alone cannot veto a write. Repeat an operation and recover the original result. Change its payload and observe rejection.
- Run the consistency suite against a freshly migrated PostgreSQL database with independent connections. Fakes may isolate consumers but cannot verify locks or rollback.

## M2 Ingestion

**Own** Provider triggers, collection, interpretation, role prompts and conversion to create-only batches. M7 supplies model infrastructure. M1 commits. No semantic cleanup or Space search on admission. **C1, C2, C8, C12, C13.**

- Import a real authorized PR, initialize from background material and process human feedback, standalone and about an Alert. Show the captured scope and verifiable locator for each atomic draft.
- Demonstrate zero, one and multiple drafts. Empty success leaves nothing. Refusal, truncation and malformed output fail visibly. Missing coverage cannot become a claim of absence.
- Leave one Belief of a pull request misquoted after the repair. Admit the others with the whole Source in one commit and name the omission in Trace. Fail when none is grounded, and when the repair is cut off or incomplete. Text and Human deliveries fail as a whole.
- Redeliver a signal without a second commit. Admit an updated upstream version as a distinct snapshot. Simulate lost acknowledgment and recover the original operation.
- Stop transient retries after three total attempts by default. Fail permanent errors immediately. A failed signal leaves no partial admission and does not block independent signals.

Implemented in [ingestion](../src/modules/ingestion/index.ts), with simulated-model checks in [unit](../tests/unit/ingestion.test.ts) and [integration](../tests/integration/ingestion.test.ts) tests and real-model evaluations on the [sanitized scenario](../evals/ingestion/README.md) and on [public pull requests](../evals/provider-dify/README.md), including whole diffs. The Human Provider takes a typed HumanSignal with ordered turns and records only what its final turn states or confirms; the M6 handoff is in [Human interaction](architecture.md#human-interaction). Still missing: the M6 Conversation, its confirmation and references to several Alerts (T11).

## M3 Memory and Read

**Own** projection adapters, sync, aggregate retrieval and native tools. Delegate exact history and Source reads to M1. Index hits cannot establish truth. **C3, C11, C14.**

- Use one real index plus a lagging adapter. From a community change retrieve related enterprise behavior and the shared contract, or expose the actual coverage gap.
- Merge duplicate exact refs while retaining individual ranks, native results and readiness. Reject unresolvable hits. The caller uses one search entry.
- Replay duplicate commits, interrupt sync and restart without advancing past a failed commit. When the configured wait expires, use available projection state and record actual checkpoint/coverage. Unavailable remains unavailable; no fallback scan or repeated deferral.
- Swap embedding profiles, including a same-dimension model change. Reject mixed spaces and verify coherent cutover without modifying canonical Beliefs.
- Advance core and cluster independently during one investigation. Verify each recorded read retains its own progress and exact revisions on replay.
- Rebuild from snapshot plus replay. Compare canonical IDs, revisions and basis. Exclude retired heads from default search while preserving exact lookup.
- Keep projection storage in its own Memory database, apart from Core. Show that Core holds no projection table, that canonical admission works while Memory is down, and that dropping and rebuilding Memory leaves Core unchanged.
- Expose the semantic and lexical channels, neighbors and clusters as optional, self-describing capabilities. Verify discovery, independent invocation, absence and degradation, and that search is unchanged with any subset.

**Status.** [Implemented](../src/modules/memory/index.ts): one hybrid projection on PostgreSQL, sync with checkpoints, rebuild and encoder cutover, optional clusters (connected components), two native capabilities and a lagging test adapter in the tests. Independent entry: `createMemory` over a `CanonicalReader & CommitFeed`, a projection store and an `EmbeddingModel`; `bun run start sync` and `bun run start search --text <query>` from the command line. Fixtures: the `memory-*` [integration tests](../tests/integration/memory-sync.test.ts) with simulated encoders, and `bun run eval:retrieval` with the configured profile on hand-written Beliefs of the publishing-defaults captures.

## M4 Investigator

**Own** bounded exploration, grounded judgments and selection of Review exposure. M4 ends when its Judgment is recorded. M7 Runtime alone commits it through M1 and publishes it through M6. M6 owns delivery. M5 owns all maintenance of existing cognition. **C3, C4, C6–C10, C16.**

- Start fresh runs from one or many seeds. Discover a related premise outside the work unit and a single-product intent change using the same tools. Exercise the [Harness](architecture.md#investigator) with mixed scopes, noise and an indirect exception. Stop within the configured round, time and token budgets.
- Exercise a Seed with several similar Beliefs from one Source and relevant evidence elsewhere. Compare the initial search with the bounded Harness run on the same frozen corpus and settings, using the [T08/T09 joint baseline](https://github.com/GareArc/beliefloop/pull/50) as the starting comparison. Show in Trace which contract or feedback revisions were retrieved, inspected and adopted or left out, and why. Keep a useful same-source exception in the fixture. Report misses and actual usage without feeding expected answers into the plan.
- Run the same Seed under different capability sets: stable operations only, plus each optional capability, all, and one optional capability unavailable. The Harness must not change. Missing or degraded capabilities must lead to honest coverage, never to a failure or a fabricated result. Sync projections before the wait in `drain` and `investigate`.
- Pair solo and grouped runs on identical inputs. Inject an extra plan key, duplicate result and omitted seed. Verify selective repair, explicit unresolved coverage on exhaustion and no cross-seed citation without an actual read for that Seed. Runtime rejects incomplete/extra/duplicate Result coverage before recording and accepts explicit unresolved or covered-with-no-finding. Output and evidence bindings are nested per Seed. See [pilot evidence](../evals/tracer-bullets.md#paired-batch-pilot).
- Show no finding, a silent inference, a feed-only and a notified Alert. Missing coverage remains unknown. Do not label a policy difference a defect without support.
- Produce two outputs with different adopted premises. Resolve their individual read bindings and exact targets, including two questions without a new mutation. Reject invalid target indices and evidence before recording. Reject all revise/retire attempts.
- Pass the held-out and counterexample checks below with a real model and no private session memory.
- If [Skeptic](architecture.md#optional-skeptic-policy) is enabled, test a valid feed-only question, an unsupported claim, an unpaired create and an attempted notification. Reject invalid outputs before writing. A tick must drain without scheduling itself.

**Status.** The Investigator is [implemented](../src/modules/investigation/index.ts); see [how it works](architecture.md#investigator). The Skeptic is not. Independent entry: `createInvestigator({ read, gateway })` with any `CognitiveRead` and `ModelGateway`. Fixtures: the [unit tests](../tests/unit/investigation/investigator.test.ts) with a scripted model, the [integration tests](../tests/integration/investigation.test.ts) with a simulated vendor, and `bun run investigate:demo` with the real model. Whether it finds the right things is decided by the cognitive evaluation, not by these.

**T11 handoff (M4 → M7 → M6).** M4 never calls M6. A Review is an output of the Judgment: what was worth human attention at the time of the investigation, with its evidence. It is no Belief, and nothing updates it later. Runtime publishes the recorded judgment through `ReviewDesk`, and `bindServices: () => ({ desk })` is all that M6 has to provide to switch investigations on in `serve`, `drain` and `investigate`. M6 does not exist yet. Until then only a recording test double receives Reviews.

- *Input.* A `ReviewPublication`: the judgment's TraceRef, the JudgmentRecord and its commit, or `null` if nothing was created. Each Review output is identified by `(operationId, output)`. `reviewTarget(record, position, commit)` gives its exact target and `evidenceOf(record, position)` its evidence. The question, the reason and the delivery stand in the output.
- *Representation.* M6 will show each Review to people as one immutable Alert, with the time of the investigation and its evidence. Its only state is personal: read or unread.
- *Retries.* A retry publishes the same operation, judgment and commit again. M6 must return the same Reviews and deliver nothing twice. `findByOperation` must answer for Trace.
- *Similar Reviews.* Several Seeds of one change can lead to similar Reviews. Nothing upstream removes them, and the POC accepts that.
- *Feedback.* It comes back as a new commit of the Human Provider and becomes an ordinary Seed. Nothing else has to notify M4.
- *Transitional contract.* `Review` and `ReviewDesk` in [review.ts](../contracts/review.ts) still carry a workflow state and replies from the earlier design. M4 and M7 use neither. T11 settles this: see [contract gaps](architecture.md#contract-gaps-for-t11).

## M5 Dream

**Own** Deduplicator, Curator and Synthesizer strategies. Reuse the shared work unit, retrieval and mutation ports. No hard deletion or full-space audit. **C5, C7, C15.**

- Exercise each strategy manually and on its configured timer. Advance separate cursors through bounded increments. Skip overlaps and empty work without a model call.
- Consolidate equivalent Inferred claims with source coverage intact; keep equivalent Observed/Asserted as independent historical claims. Preserve distinct scopes and concrete claims when synthesizing a higher-level inference.
- Retire an explicitly superseded claim without modifying its original scope or basis. Retain an old but supported claim and a low-confidence claim without contrary evidence. Verify historical access.
- Simulate a concurrent revision. Skip the conflicting edit without overwriting it or recursively scheduling maintenance.

## M6 Interaction

**Own** two independent capabilities: Alerts (Review publication, feed, notification, read state) and Conversation (Ask, Teach, references, confirmation and submission). Also own Belief inspection and Trace presentation. Delegate reads to M3, interpretation and admission to M2, evidence traversal to M8. M5 maintains existing cognition. See [Human interaction](architecture.md#human-interaction) for the design and its contract gaps. **C5–C7, C9, C10, C16.**

- Search and filter a feed-only and a notified Alert. Both reach the exact judgment, its time, the Belief revision and the Source. Replaying publication creates no second Alert. Separate investigations may repeat questions; defer semantic matching until demonstrated need.
- Read an Alert and mark it read and unread. Cognition, the Alert and other people's read state stay unchanged.
- Teach in a Conversation without an Alert. Reference several Alerts and Beliefs in one Conversation, and one Alert from two Conversations. Refuse a reference that does not resolve.
- Ask and get a cited answer, also when only the stable read operations exist. Leave a discussion unconfirmed. Neither creates a Source, Belief, commit or investigation.
- Confirm after several turns with a disagreement and an agent's proposal. Submit one immutable transcript once: the original question and referenced context, the attributed Turns in order, and the confirming person's final Turn. Show that only the claims it states or confirms become scoped assertions, and that observations stay unchanged and independently verifiable, as does the Alert. An uncertain final Turn admits nothing.
- Interrupt after admission and retry with the same submission ID. Recover the same commit without a second write or model call. Reject changed content under that ID. A failed submission stays visible and retryable.
- Trace an assertion to its transcript and to every Alert and Belief that the submission referenced. No persistent Investigator conversation is needed.
- Demonstrate the feed, Belief detail, evidence and execution views. Then show a later investigation that retrieves and adopts the confirmed revision, and ask about the difference.

## M7 Platform

**Own** Runtime, Runner, Composition Root, model infrastructure, resource lifetime and startup. Providers own signal acquisition. Domain modules own their prompts. **C11–C14.**

- Start the POC with one command. Invoke each service separately via its normal entry. Verify pooled reuse, isolated attempt context and cleanup on success, cancellation and exception.
- Exercise both count and time triggers. Partition 100 external seeds at the configured unit size and verify the common batch high watermark. Batch is execution-only: preserve each independent Seed result, no standalone Work Unit records. Bound concurrent runs independently of unit size.
- Restart interrupted dispatch without losing eligible work or duplicating commits. Internal writes synchronize projections without self-investigation. Runtime alone completes a recorded Judgment: commit through M1, then publication through M6. Resume unfinished Review publication without repeating inference, and publish nothing after a rejected commit.
- Override only Investigator with a second model adapter. Verify the other roles and embedding profile stay unchanged. Reject missing active credentials and unsupported tools without silent fallback. Check model attribution and secret redaction in Trace.
- Exercise schema validation, timeout, cancellation, global concurrency and a single retry budget across layers. Verify hard call/deadline bounds, soft token allowance based on reported usage, remaining budget across retries (including zero-token recovery), and isolated Run state and the [Gateway contract](architecture.md#model-gateway-and-usage-contract).

## M8 Trace

**Own** recorder, cross-run resolution and deterministic explanation. Module authors instrument their own call sites. M6 renders the result. **C1, C9, C12, C16.**

- Record interleaved calls, actual bounded reads, sanitized model I/O, failures, decisions and commits. Distinguish retrieved candidates from the adopted basis of each output.
- Reconcile a shared judgment, a rejected call, its repair and a compression call against a fake usage ledger. Check cache and reasoning subsets, missing counters and repeated Trace traversal without double counting.
- Resolve from a Review, run or exact revision through prior runs and feedback to original locators. Rebuild indexes and retire a premise. With model access disabled, show the same recorded results and historical versions.
- Mark unavailable branches without fabricating data. Resolve causal root operations from `causes`, not stored root/cause IDs. Interrupt after commit, reconcile only verifiable links and withhold publication while required trace evidence is missing.

## Optional Distiller experiment

Can run in parallel using M3 read fixtures and M7 model usage accounting. [Distiller](architecture.md#distiller) is an independent reader outside the required M1–M8 delivery path. For a C11/C12 demonstration, inspect a claim back to sampled revisions, swap the grouping strategy without changing canonical state, and disable Briefs without blocking ingestion. Report weak or negative results. No additional acceptance gate.

## Shared integration proof

Use authorized sanitized inputs and fixed expectations. Test I/O deterministically with doubles, then exercise real retrieval and model calls. Record input/version, model configuration, observed refs, failures and unknowns. Never hardcode matches or judgments.

1. **Discover.** Import independent observations of community and enterprise publication defaults and evidence of shared publishing capability. Ask whether the divergence is intended. A missing enterprise observation in a separate variant must remain unknown.
2. **Learn.** In a Conversation that references the Alert, confirm that community should default to public and enterprise to restricted. Trace both concrete assertions to the submitted transcript. Observed behavior and the Alert stay unchanged.
3. **Reuse.** Run the same held-out enterprise publishing entry point in three isolated evaluation states from identical initial cognition. Control has no feedback; World A says enterprise must default to restricted; World B says enterprise must default to public. Admit each world's feedback through the same Provider. Hold input, tools, prompt, model and configuration fixed. Verify Formation, Retrieval, Adoption of exact revisions, and the corresponding Decision; expose unresolved results and actual failures. This is the one fixed Counterfactual Evaluation group (product §9.5). A read Alert, a finished Conversation or a successful submission alone cannot pass.
4. **Challenge.** Use a scope-outside counterexample to ensure a learned exception does not suppress unrelated findings, and a single-product intent change. No global suppression or special domain engine.
5. **Recover.** Repeat with a lagging index, a competing edit, duplicate delivery and interrupted publication. After Dream consolidation, show both historical evidence and current scoped answers.
