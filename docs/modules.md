# Module responsibilities and acceptance

POC design targets, not implementation status. M1–M8 identify responsibility boundaries in one modular monolith. They imply neither staffing nor deployment units. [Architecture](architecture.md) owns the contracts. [Product §11.3](product.md) owns C1–C16. The checks below show how to demonstrate those outcomes.

## Parallel development

Agree on shared schemas, a sanitized scenario and contract-compatible test doubles first. Consumers can then start all eight slices independently. Replace doubles one boundary at a time. Keep one implementation of each public capability.

| Module | Start independently with | First real integration |
|---|---|---|
| [M1 Cognitive Core](#m1-cognitive-core) | PostgreSQL, binary capture and competing writers | M2 admission and M3 ordered replay |
| [M2 Ingestion](#m2-ingestion) | Recorded PR, document and human feedback, fake Gateway and Lifecycle | M1 writes, M7 model calls, M6 feedback submissions |
| [M3 Memory & Read](#m3-memory-and-read) | Snapshot and commit stream, delayed test index | M1 history and M4 retrieval |
| [M4 Investigator](#m4-investigator) | Fixture reads, real model, recording writer | M3 search, M8 trace; M7 completes through M1 commit and M6 Ticket |
| [M5 Dream](#m5-dream) | Dirty refs, scoped duplicates and replacements | M7 timer, M3 reads and M1 writes |
| [M6 Interaction](#m6-interaction) | Stub Tickets, evidence tree and a fake feedback intake | Approved M4 questions, M8 evidence, M2 admission, M3 reads |
| [M7 Platform](#m7-platform) | Fake clock, fake services and a failing model | Real dispatch from M1, M4 and M5 execution |
| [M8 Trace](#m8-trace) | Interleaved run events and retired Beliefs | Instrument M7 calls and M3 reads, link M1 commits to M6 |

Sign-in, members and groups, settings, model settings and the runtime administration are modules beside M1–M8, with the [same rules](architecture.md#product-boundaries). The notifications, personal state, the audit log and the assistant follow them too. A new operation of the API can start as a planned one: its contract, fixtures and contract tests stand, and the owner writes the use case and its adapter.

Every module must run independently through the same public service entry used by the application. Supply a repeatable fixture, contract tests, a failure case and evidence from a real integration. Record the command, observed output and limitations. Label mocks and replay. A module demo alone cannot establish product acceptance.

## M1 Cognitive Core

**Own** Belief Space, Lifecycle Manager, SourceStore, canonical persistence, migrations and Unit of Work. Producers propose mutations. Only M1 writes canonical data. M1 does not decide product intent. **C1, C2, C5, C10, C13.**

- Round-trip all kinds and bytes. Reject cyclic evidence, semantic edits and role violations. Demonstrate atomic replacement and that content and creation survive a retirement.
- Inject failure after capture and after a Belief. Verify no orphan, retirement, deduplication entry or log change. Successful batches return one ordered commit.
- Race two retirements of one Belief. One wins, and the other reports a conflict and writes nothing. A retired premise alone cannot veto a write. Repeat an operation and recover the original result. Change its payload and observe rejection.
- Run the consistency suite against a freshly migrated PostgreSQL database with independent connections. Fakes may isolate consumers but cannot verify locks or rollback.

**Status.** [Implemented](../backend/src/modules/cognitive-core/index.ts) with the lifecycle of v0.6: Create and Retire, atomic replacement with a link. The [consistency suite](../backend/tests/conformance/cognitive-core.ts) runs on the double and on [PostgreSQL](../backend/tests/integration/cognitive-core.test.ts).

## M2 Ingestion

**Own** Provider triggers, collection, interpretation, role prompts and conversion to create-only batches. M7 supplies model infrastructure. M1 commits. No semantic cleanup or Space search on admission. **C1, C2, C8, C12, C13.**

- Import authorized merged-main PRs, ordinary and guidance document versions and a confirmed Ticket snapshot. Test disabled sources, duplicate polling and verifiable locators.
- Exercise zero, one and multiple drafts. Empty ingestion creates no Belief. Preserve the M6 resolution. Expose model failures separately.
- Leave one Belief of a pull request misquoted after the repair. Admit the others with the whole Source in one commit and name the omission in Trace. Fail when none is grounded, and when the repair is cut off or incomplete. Text and Human deliveries fail as a whole.
- Redeliver a signal without a second commit. Admit an updated upstream version as a distinct snapshot. Simulate lost acknowledgment and recover the original operation.
- Stop transient retries after three total attempts by default. Fail permanent errors immediately. A failed signal leaves no partial admission and does not block independent signals.

Implemented in [ingestion](../backend/src/modules/ingestion/index.ts), with simulated-model checks in [unit](../backend/tests/unit/ingestion.test.ts) and [integration](../backend/tests/integration/ingestion.test.ts) tests and real-model evaluations on the [sanitized scenario](../backend/evals/ingestion/README.md) and on [public pull requests](../backend/evals/provider-dify/README.md), including whole diffs. The Human Provider takes a typed HumanSignal with ordered turns and records only what its final turn states or confirms. [M6](architecture.md#tickets-in-m6) hands it one frozen resolution per Ticket. [Built-in sources](architecture.md#built-in-sources) collect merged pull requests and keep document versions, checked with a simulated GitHub and model on [PostgreSQL](../backend/tests/integration/sources.test.ts) and over [HTTP](../backend/tests/integration/intake-api.test.ts). A chosen period, a single pull request, material that is only read and the progress are checked in [selected intake](../backend/tests/integration/selected-intake.test.ts).

## M3 Memory and Read

**Own** projection adapters, sync, aggregate retrieval and native tools. Delegate exact history and Source reads to M1. Index hits cannot establish truth. **C3, C11, C14.**

- Use one real index plus a lagging adapter. From a community change retrieve related enterprise behavior and the shared contract, or expose the actual coverage gap.
- Merge duplicate exact refs while retaining individual ranks, native results and readiness. Reject unresolvable hits. The caller uses one search entry.
- Replay duplicate commits, interrupt sync and restart without advancing past a failed commit. When the configured wait expires, use available projection state and record actual checkpoint/coverage. Unavailable remains unavailable; no fallback scan or repeated deferral.
- Swap embedding profiles, including a same-dimension model change. Reject mixed spaces and verify coherent cutover without modifying canonical Beliefs.
- Advance core and cluster independently during one investigation. Verify each recorded read retains its own progress and the Beliefs as they were read, on replay.
- Rebuild from snapshot plus replay. Compare canonical IDs, states and basis. Exclude retired Beliefs from default search while preserving exact lookup.
- Keep projection storage in its own Memory database, apart from Core. Show that Core holds no projection table, that canonical admission works while Memory is down, and that dropping and rebuilding Memory leaves Core unchanged.
- Expose the semantic and lexical channels, neighbors and clusters as optional, self-describing capabilities. Verify discovery, independent invocation, absence and degradation, and that search is unchanged with any subset.

**Status.** [Implemented](../backend/src/modules/memory/index.ts): one hybrid projection on PostgreSQL, sync with checkpoints, rebuild and encoder cutover, optional clusters (connected components), two native capabilities and a lagging test adapter in the tests. Independent entry: `createMemory` over a `CanonicalReader & CommitFeed`, a projection store and an `EmbeddingModel`; `bun run start sync` and `bun run start search --text <query>` from the command line. Fixtures: the `memory-*` [integration tests](../backend/tests/integration/memory-sync.test.ts) with simulated encoders, and `bun run eval:retrieval` with the configured profile on hand-written Beliefs of the publishing-defaults captures.

## M4 Investigator

**Own** bounded exploration, grounded judgments and selection of exposure. M4 ends when its Judgment is recorded. M7 Runtime alone commits it through M1 and publishes it through M6. M6 owns delivery. M5 owns all maintenance of existing cognition. **C3, C4, C6–C10, C16.**

- Start fresh runs from one or many seeds. Discover a related premise outside the work unit and a single-product intent change using the same tools. Exercise the [Harness](architecture.md#investigator) with mixed scopes, noise and an indirect exception. Stop within the configured round, time and token budgets.
- Exercise a Seed with several similar Beliefs from one Source and relevant evidence elsewhere. Compare the initial search with the bounded Harness run on the same frozen corpus and settings, using the [T08/T09 joint baseline](https://github.com/GareArc/beliefloop/pull/50) as the starting comparison. Show in Trace which contract or feedback Beliefs were retrieved, inspected and adopted or left out, and why. Keep a useful same-source exception in the fixture. Report misses and actual usage without feeding expected answers into the plan.
- Run the same Seed under different capability sets: stable operations only, plus each optional capability, all, and one optional capability unavailable. The Harness must not change. Missing or degraded capabilities must lead to honest coverage, never to a failure or a fabricated result. Sync projections before the wait in `drain` and `investigate`.
- Pair solo and grouped runs on identical inputs. Inject an extra plan key, duplicate result and omitted seed. Verify selective repair, explicit unresolved coverage on exhaustion and no cross-seed citation without an actual read for that Seed. Runtime rejects incomplete/extra/duplicate Result coverage before recording and accepts explicit unresolved or covered-with-no-finding. Output and evidence bindings are nested per Seed. See [pilot evidence](../backend/evals/tracer-bullets.md#paired-batch-pilot).
- Show no finding, a silent inference, a feed-only Ticket proposal and a priority one. Do not label a policy difference a defect without support.
- Search for something that is not found. It stays “not found in this investigation” in the Judgment and Trace, without a new Belief, a Ticket proposal or a claim that it does not exist. A verified dependency with an unconfirmed adaptation may be asked about, with the unresolved part named.
- Produce two outputs with different adopted premises. Resolve their individual read bindings and exact targets, including two questions without a new mutation. Reject invalid target indices and evidence before recording. Reject every attempt to retire.
- Pass the held-out and counterexample checks below with a real model and no private session memory.
- Test Skeptic discovery and final review, including absent evidence, unrelated counterevidence and suppression without recursive proposals.

**Status.** The Investigator is [implemented](../backend/src/modules/investigation/index.ts); see [how it works](architecture.md#investigator). So is the [Skeptic](architecture.md#skeptic-policy), both its conflict investigation and its final review, which Runtime schedules. Independent entries: `createInvestigator`, `createSkeptic` and `createCandidateReviewer`, each with `{ read, gateway }` for any `CognitiveRead` and `ModelGateway`. Fixtures: the [unit tests](../backend/tests/unit/investigation/investigator.test.ts) with a scripted model, the integration tests of the [Investigator](../backend/tests/integration/investigation.test.ts) and the [Skeptic](../backend/tests/integration/skeptic.test.ts) with a simulated vendor, and `bun run investigate:demo` and `bun run eval:skeptic` with the real model. Whether it finds the right things is decided by the cognitive evaluation, not by these.

**Handoff (M4 → M7 → M6).** M4 never calls M6. A question is an output of the Judgment: what was worth human attention at the time of the investigation, with its evidence. It is no Belief, and nothing updates it later. Runtime keeps it as a private candidate, has it reviewed and hands the approval to the `TicketPublisher`. The [loop test](../backend/tests/integration/finding-loop.test.ts) runs the whole path as a normal start binds it, with a simulated model.

- *Input.* `Approved`: the JudgmentRecord, its proposer, its commit, or `null` if nothing was created, and the recorded disposition. Each question is identified by `(operationId, output)`. `reviewTarget(record, position, commit)` gives its exact target and `evidenceOf(record, position)` its evidence. The question, the reason and the delivery stand in the output.
- *Freeze.* Store approved content, delivery and Tag IDs once, in one step with the check that every premise is still Active. Otherwise answer `outdated` with the retired ones.
- *Retries.* A retry hands over the same candidate and approval again. M6 must return the same Ticket and deliver nothing twice. `findByOperation` must answer for Trace.
- *Similar questions.* Several Seeds of one change, or both roles, can lead to similar questions. The final review suppresses one that an open Ticket clearly asks already, and keeps it in doubt. It needs `findOpen` of M6 for that. See the [Skeptic](architecture.md#skeptic-policy) and its known limits.
- *Feedback.* It comes back as a new commit of the Human Provider and becomes an ordinary Seed. Its `causes` must name the operation that asked, or Trace cannot lead from the answer back to the Ticket. Nothing else has to notify M4.

## M5 Dream

**Own** Deduplicator, Curator and Synthesizer strategies. Reuse the shared work unit, retrieval and mutation ports. No hard deletion or full-space audit. **C5, C7, C15.**

- Exercise bounded random sampling, empty input and direct dependent checks. Repeats across ticks are allowed. Explicit guidance targets admitted IDs. Ordinary admission does not enqueue dedicated Dream work.
- Consolidate equivalent Inferred claims with source coverage intact; keep equivalent Observed/Asserted as independent historical claims. Preserve distinct scopes and concrete claims when synthesizing a higher-level inference.
- Retire an explicitly superseded claim without modifying its original scope or basis. Retain an old but supported claim and a low-confidence claim without contrary evidence. Verify historical access.
- Simulate a competing retirement, skip stale writes and reconsider only direct dependents. Verify that an independently supported conclusion can survive.

**Status.** [Implemented](architecture.md#dream-best-effort) as one check of one Belief that retires, corrects or merges, on a timer and for guidance. A higher-level synthesis of concrete claims is not. Independent entries: `createDream` with `{ read, lifecycle, gateway }`, and `bun run start maintain` for one pass now. Fixtures: the unit tests of the [decision](../backend/tests/unit/dream/dream.test.ts) and the [schedule](../backend/tests/unit/runtime/maintenance.test.ts) with simulated answers, the [integration test](../backend/tests/integration/maintenance.test.ts) of a guidance update, and `bun run eval:dream` with the real model.

## M6 Interaction

**Own** the [two freezes and Topic lifecycle](interaction.md). **C5, C6, C9, C16.**

- Publish ordinary and priority findings exactly once. Keep read receipts personal. Retry after interruption and expose every adopted evidence branch.
- Race a comment against resolution. Verify one frozen transcript with explicit conclusion, failed retry, empty admission and no reopen. Show actual subsequent adoption, distinct from retrieval.
- Exercise normalized candidate reuse, zero votes on suppression, promotion at two distinct published Tickets by default, no backfill, stable pins and counts after restart. Defer Topic retirement and semantic merging.
- Confirm a single Workspace and unchanged cognitive access across personnel Groups.

**Status.** Publication, personal read state, discussion, resolution, its processing and the reads for a feed and an inbox are [implemented](architecture.md#tickets-in-m6). Run `bun test tests/integration/interaction.test.ts` in `backend/` with the database started. It takes an approved finding of the [development scenario](../backend/evals/development/scenario.ts) through the real stores and the real Human Provider, with races between two connection pools and a simulated model. [Another test](../backend/tests/integration/interaction-serving.test.ts) runs it in the composed application. [Topic Lifecycle](architecture.md#topics-in-m6) is implemented: `bun test tests/integration/topics.test.ts` covers binding, races, promotion, pins and privacy with written proposals, and `bun scripts/topics-cold-start.ts` counts on real models what the roles suggest when the catalog is empty (paid). The [workspace operations](api.md) serve the findings over HTTP, and `bun test tests/integration/workspace-api.test.ts` compares pages, totals and counts under every pair of filters. Pending: the user interface.

## M7 Platform

**Own** Runtime, Runner, Composition Root, [model infrastructure](model-platform.md), resource lifetime and startup. Providers own signal acquisition. Domain modules own their prompts. **C11–C14.**

- Start the POC with one command. Invoke each service separately via its normal entry. Verify pooled reuse, isolated attempt context and cleanup on success, cancellation and exception.
- Exercise both count and time triggers. Partition 100 external seeds at the configured unit size and verify the common batch high watermark. Batch is execution-only: preserve each independent Seed result, no standalone Work Unit records. Bound concurrent runs independently of unit size.
- Restart interrupted dispatch without losing eligible work or duplicating commits. Internal writes synchronize projections and may trigger bounded work. Test periodic Seed accounting across restarts. Runtime alone completes a recorded Judgment: commit through M1, then candidate checks and publication through M6. Resume an unfinished review or publication without repeating inference, and publish nothing after a rejected commit.
- Override only Investigator with a second model adapter. Verify the other roles and embedding profile stay unchanged. Reject missing active credentials and unsupported tools without silent fallback. Check model attribution and secret redaction in Trace.
- Exercise schema validation, timeout, cancellation, global concurrency and a single retry budget across layers. Verify hard call/deadline bounds, soft token allowance based on reported usage, remaining budget across retries (including zero-token recovery), and isolated Run state and the [Gateway contract](architecture.md#model-gateway-and-usage-contract).

**Status.** [Implemented](architecture.md#lifecycle-and-trigger-policy). Fixtures without a real model: the [allowance and exploration](../backend/tests/integration/dispatch-seeds.test.ts), [candidates and their recovery](../backend/tests/integration/dispatch-candidates.test.ts), [killed processes](../backend/tests/integration/dispatch-recovery.test.ts), and `bun run simulate:dispatch`.

## M8 Trace

**Own** recorder, cross-run resolution and deterministic explanation. Module authors instrument their own call sites. M6 renders the result. **C1, C9, C12, C16.**

- Record interleaved calls, actual bounded reads, sanitized model I/O, failures, decisions and commits. Distinguish retrieved candidates from the adopted basis of each output.
- Reconcile a shared judgment, a rejected call, its repair and a compression call against a fake usage ledger. Check cache and reasoning subsets, missing counters and repeated Trace traversal without double counting.
- Resolve from a Ticket, run or Belief through prior runs and feedback to original locators. Rebuild indexes and retire a premise. With model access disabled, show the same recorded results, with what each run saw apart from the present state.
- Mark unavailable branches without fabricating data. Resolve causal root operations from `causes`, not stored root/cause IDs. Interrupt after commit, reconcile only verifiable links and withhold publication while required trace evidence is missing.

**Status.** Implemented, with [both directions of a Ticket](../backend/tests/integration/ticket-trace.test.ts) on a simulated Investigator and simulated Tickets, and [on the real ones](../backend/tests/integration/finding-loop.test.ts). The [evidence operations](api.md) show it over HTTP, and `bun test tests/integration/evidence-api.test.ts` looks for the text and the runs of private candidates in every answer.

## Optional Distiller experiment

Can run in parallel using M3 read fixtures and M7 model usage accounting. [Distiller](architecture.md#distiller) is an independent reader outside the required M1–M8 delivery path. For a C11/C12 demonstration, inspect a claim back to sampled Beliefs, swap the grouping strategy without changing canonical state, and disable Briefs without blocking ingestion. Report weak or negative results. No additional acceptance gate.

## Shared integration proof

Use authorized sanitized inputs and fixed expectations. Test I/O deterministically with doubles, then exercise real retrieval and model calls. Record input/version, model configuration, observed refs, failures and unknowns. Never hardcode matches or judgments.

1. **Discover.** Import independent observations of community and enterprise publication defaults and evidence of shared publishing capability. Ask whether the divergence is intended. A missing enterprise observation in a separate variant must remain unknown.
2. **Learn.** Resolve the published Ticket once with scoped feedback. Trace both concrete assertions to the frozen transcript. Observed behavior and published evidence stay unchanged.
3. **Reuse.** Run the same held-out enterprise publishing entry point in three isolated evaluation states from identical initial cognition. Control has no feedback; World A says enterprise must default to restricted; World B says enterprise must default to public. Admit each world's feedback through the same Provider. Hold input, tools, prompt, model and configuration fixed. Verify Formation, Retrieval, Adoption of the exact Beliefs, and the corresponding Decision; expose unresolved results and actual failures. This is the one fixed Counterfactual Evaluation group (product §9.5). A read Alert, a closed Ticket or a successful submission alone cannot pass.
4. **Challenge.** Use a scope-outside counterexample to ensure a learned exception does not suppress unrelated findings, and a single-product intent change. No global suppression or special domain engine.
5. **Recover.** Repeat with a lagging index, a competing edit, duplicate delivery and interrupted publication. After Dream consolidation, show both historical evidence and current scoped answers.

Execute the [four integrated scenarios](mvp-sprint.md) on one recorded SHA. Work on #36, #37 and #61 can overlap #34. Keep the locked learning proof independent of development examples. Record gaps and defer quality tuning to #69.
