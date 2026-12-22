# Architecture

**Status: POC product baseline v0.5; approved contract-first architecture baseline. Startup, migrations, readiness, the [shared contracts](../contracts/index.ts), the [cognitive core](../src/modules/cognitive-core/index.ts) (M1), [Providers](#provider-contract) (M2), the [Memory projection and Cognitive Interface](#cognitive-read-contract) (M3), [Runtime and Runner](#runtime-and-runner) with model access (M7) and the [trace module](../src/modules/trace/index.ts) (M8) are implemented. The Investigator (M4, T10), Dream (M5) and Interaction (M6, T11) are not.** The rationale and product acceptance are canonical in [product.md](product.md) §2–11; this file owns the engineering boundary map and agreed design before code lands. The files in `contracts/` define every shared shape and port. This file keeps their meaning and reasons, and does not repeat them. Product journey, rationale and C1–C16 stay in product.md; See [module responsibilities and acceptance](modules.md) for independently verifiable handoffs.

![Architecture](../assets/brand/architecture.svg)

## Boundary map

| Component | Receives / reads | Owns / produces |
|---|---|---|
| Provider (Listener, Collector, Interpreter) | Its own authorized external/init/feedback signals | Prepared immutable snapshots and zero or more grounded drafts; create-only atomic admission |
| SourceStore | Authorized bytes and metadata | Immutable captured bytes and stable Source refs |
| Lifecycle Manager / Belief Space | Mutation Batch, exact expected revisions | Canonical revisions, heads, ordered durable Commit Log and typed outcomes |
| Memory Projection | Ordered commits, rebuild snapshot | Rebuildable derived storage it owns, an independent durable checkpoint and optional self-describing capabilities |
| Cognitive Interface | Stable search, get and readSource; optional capabilities discovered at runtime | Exact refs, explicit freshness and coverage; no cognition writes |
| Runtime | Committed external deltas, optional Provider dispatch, scheduled/manual cognitive triggers | Batch, persistent dispatch, concurrency, retry and freshness policy |
| Runner (inside Runtime) | Execution context and module operation | A single Run; cancellation, budget and execution instrumentation |
| Investigator | Changed seeds, Cognitive Interface | Bounded independent Seed discovery and create-only Inferred proposals; review-worthy findings |
| Skeptic (optional M4 policy) | Small independent sample and related reads | Feed-only questions, through the same Judgment handoff |
| Dream | Bounded incrementally changed seeds and Cognitive Interface | Independent Deduplicator / Curator / Synthesizer strategies; best-effort maintenance |
| Distiller (optional) | Scoped Cognitive Interface reads | Rebuildable [Briefs](#distiller) for inspection and optional context |
| Instrumentation | Actual calls, inputs, results and judgments | Immutable linked Run traces and recorded read snapshots |
| [Interaction](#human-interaction) (M6) | Committed finding, exact revision, trace; what people write | Alerts in a searchable feed, some notified; an independent Conversation; confirmed transcripts submitted through the Human Provider |

Only Lifecycle writes canonical cognition; role modules use public ports, not another module's tables. New source bytes and their first Belief drafts become durable in the same admission transaction. Projections are derived; read candidates are not automatically premises. A Review is a point-in-time output, not a cognitive entity.

## Engineering architecture and stack

### Minimal ARD

**POC target, not implementation evidence.** One TypeScript/Bun modular monolith and one PostgreSQL server with two logical databases: Core for canonical cognition, dispatch and Trace, and Memory for the derived storage that projections own (pgvector, pg_trgm). Serve the built React/Vite workbench from the app via Hono (HTTP and SSE). Start both with Compose, run migrations before readiness and keep individual module entry points on the same composition root. No separate broker, graph server, Python service or agent server. Use one shared Belief Space with full read access to admitted team material. No tenant, workspace, account, application auth, access labels, audience, RBAC, ACL or visibility filtering in the POC. Keep actor attribution, trusted role wiring, domain invariants, source admission and secret hygiene. Run as a restricted demo environment with only approved shared fixtures.

| Boundary | Implementation choice | Reason |
|---|---|---|
| Shared messages | Zod schemas in `contracts/`, derive TypeScript and model-facing JSON Schema | Validate untrusted input once per boundary without parallel editable types |
| Persistence | Drizzle ORM over Bun SQL, Drizzle Kit migrations | Typed repositories with explicit SQL for locking, vector search and ordered replay |
| Models | Vercel AI SDK Core behind M7, configurable DeepSeek adapter first | The role controls each step. No graph runtime or second orchestration layer |
| Verification | Bun tests, TypeScript typecheck, real PostgreSQL integration fixtures | Exercise the same transaction and extension semantics locally and in CI |

**Delivery order.** Start with user-supplied material through Text, replayable PR and Human Providers. No autonomous bootstrap crawler. Prove capture → search → judgment → Alert → confirmed feedback → a different decision on a held-out change first. Then exercise maintenance, lag, recovery and provenance against [module acceptance](modules.md). This sequence leaves C1–C16 intact. Optional sampling, Brief injection and 3D rendering are outside the critical path.

### Executable contracts

Import everything from `contracts/`. Types, validation and model-facing JSON Schema all derive from the same Zod definitions.

| File | Defines |
|---|---|
| [primitives.ts](../contracts/primitives.ts), [failure.ts](../contracts/failure.ts) | IDs, text, time, hashes, watermarks, TraceRef, OperationError |
| [actor.ts](../contracts/actor.ts) | ActorRef and the trusted ActorContext |
| [cognition/](../contracts/cognition/belief.ts) | Belief, BeliefDraft, Basis, [Source, SourceRef](../contracts/cognition/source.ts) |
| [mutation.ts](../contracts/mutation.ts) | Mutation, batch, Commit, result, role matrix, Lifecycle and commit feed ports |
| [read.ts](../contracts/read.ts) | Canonical and cognitive reads, projection results and progress |
| [ingestion.ts](../contracts/ingestion.ts) | PreparedIngestion, Provider, admission result |
| [execution.ts](../contracts/execution.ts) | Invocation and execution context, budget, allowance, Runner |
| [model.ts](../contracts/model.ts) | Usage, model gateway and embedding ports |
| [judgment.ts](../contracts/judgment.ts) | Work unit, Judgment, evidence per output, seed and evidence checks, Skeptic check, role ports |
| [review.ts](../contracts/review.ts) | HumanSignal, Review, publication; partly [transitional](#contract-gaps-for-t11) |
| [trace.ts](../contracts/trace.ts) | Events, recorder, resolution |

**Two kinds of check.** A schema decides what one message alone can show: shape, enum values, a nonempty basis, duplicate targets, an index inside its own result. The owning module decides what depends on stored state: whether a reference exists, whether a target is still the head, whether an operation ID was used. Parse at each boundary, then let the owner check state. A JSON Schema cannot carry the cross-field rules, so always parse model output with the Zod schema as well.

**Outcomes.** A result that a caller must branch on is a return value with a `status`. Any other expected failure rejects with `OperationError`, whose code says whether another try can help.

**Doubles.** [tests/doubles/](../tests/doubles/cognitive-core.ts) holds simulated implementations of the ports that a module consumes. Their outputs are marked as simulated and are never product evidence. The [cognitive core suite](../tests/conformance/cognitive-core.ts) holds the stateful M1 checks. It runs against the double now, and must also pass against PostgreSQL. [publishing-defaults](../evals/publishing-defaults/README.md) holds the sanitized inputs for the shared proof.

### Module ownership and shared capabilities

Apply the [engineering principles](constitution.md#engineering-principles), not a mandatory class hierarchy. Contract shapes live outside implementations. Domain/application logic belongs to its owning module; callers use its public entry point or injected port. Separate role-specific reasoning strategies from reusable functionality.

| Capability | Owner / public boundary | Consumers |
|---|---|---|
| Canonical Belief mutation, history | belief / Lifecycle Manager, exact read | Providers, Investigator, Dream, review, memory |
| Raw source capture and lookup | source / SourceStore capability | Providers, cognitive reads, UI trace |
| Search, inspect, projection tools | memory / Cognitive Interface (canonical inspect delegates to belief, source read to source) | Investigator, Dream, UI |
| Task admission, batching, scheduling | runtime / internal scheduling and direct service invocation | providers requesting reliable dispatch, investigation, maintenance |
| Execution trace capture and lookup | trace / shared recording and query capability | Investigator, Dream, runtime, review and UI |
| Alerts and Conversation | interaction / Review Desk and Conversation; feedback delegates to the Human Provider | Runtime publishes, trace looks up, UI and people use both |
| Model Gateway, tool execution utilities, clock, ID, logging | shared technical ports and adapters | any role needing the same capability |

Expose narrow functions/services via a public `index.ts` or equivalent. Modules do not import each other's domain internals, SQL tables or adapter implementations. The composition root binds dependencies and concrete adapters; domain code is independent of Bun, database drivers, HTTP and AI vendor SDKs. Use direct calls for synchronous collaboration and the durable commit/dispatch records for asynchronous work. Reuse identical business behavior through its owner; use `shared/` only for stable cross-cutting utilities/ports, not as an ownerless business-services folder. Separate role implementations may compose the same capabilities differently. Do not merge coincidentally similar logic with different intent.

### Persistence boundary

Define stores around domain needs (e.g. BeliefStore, DispatchStore, TraceStore, ReviewStore) rather than a universal CRUD or SQL abstraction. Lifecycle owns the validation and atomic commit boundary: new revisions, head updates, operation dedupe, single Space watermark and ordered outbox commit together, even if implemented behind several internal ports. State-dependent checks belong inside the transaction or an equivalent correct concurrency control boundary. Adapters may use database-specific SQL/migrations; do not force lowest-common-denominator search on memory projections. New source snapshots and their draft creates participate in the same short admission transaction, coordinated by Lifecycle. Existing source references remain immutable.

Use PostgreSQL only, including integration tests. Store immutable Source bytes as BYTEA in the admission transaction. Serialize short writes on the single commit-counter row before checking operation identity and heads. This trades peak throughput for simple commit ordering. Keep external object storage deferred until it can meet the same rollback guarantee.

M1's stores are defined in [ports.ts](../src/modules/cognitive-core/ports.ts). One `commits` row per operation is both the ordered log entry and the deduplication record, so the two cannot disagree. `UnitOfWork.write` takes the counter lock before it runs any caller code, and it rejects when a store call failed, even if the caller caught the error.

Run every transaction through `Database.transaction`, never through Drizzle's own. **Why.** Drizzle uses Bun's `begin()`. In Bun 1.3.11 it can hang forever after the pool loses its connections, and it reports success when PostgreSQL rolled back after a caught error. `openDatabase` also never sends more queries at once than the pool has connections, because Bun then puts several statements on one connection, where a query can hang forever or lose columns. A transaction runs its statements one at a time for the same reason. Revisit this when Bun fixes all three.

A query or transaction fails as `unavailable` 30 seconds (`CALL_LIMIT_MS`) after the call, including the wait for a free connection. A call that is still waiting then sends nothing. A call without an answer may have written, and a new pool replaces the one it used. **Why.** After lost connections a pool of Bun 1.3.11 can hang in every later call, and a network that goes silent never reports an error. PostgreSQL gets the same limit as `transaction_timeout`, which needs version 17 or newer, so an abandoned transaction does not keep the counter lock. A lease on work that calls the database must last longer than the limit or be fenced. Migrations have no limit.

Each bounded context owns its repository ports. Share transaction binding, conditional writes, pagination and error translation in infrastructure. Bind repositories to the same transaction through the Unit of Work. No global mutable session. Only Lifecycle exposes Belief writes, even to another module using the same database. Drizzle definitions own physical schema only. Generate migrations with `bun run db:generate --name <name>` (Core) or `bun run db:generate:memory --name <name>` (Memory) and review them from rebased main. A contract test fails when the schema files and the latest migration of either database disagree. Never edit a merged migration. Serialize conflicting migrations and test an empty database in CI. Every process applies `drizzle/` to Core, and `drizzle-memory/` to Memory, each under an advisory lock in its own database before it listens, because Drizzle itself does not serialize concurrent migrators. Never push ad hoc schema changes to a shared database.

**Core and projection storage.** Core owns canonical cognition and its history: Beliefs, captures, commits, Trace and dispatch, in the Core database (`DATABASE_URL`). Each projection owns its derived storage, schema, migrations, progress and rebuild. No projection table, column, index or migration lives in the Core database, and nothing in Core reads projection storage. A projection reads Core only through the canonical reader and the Commit Feed: no cross-database join, no distributed transaction. Its data and its checkpoint commit together in its own storage, so it can be dropped and rebuilt from Core at any time without touching Core. An optional projection may share the Memory database or use other storage, including process memory (cluster membership does).

In the POC both are logical databases on one PostgreSQL server: Core and the Memory database of M3 (`MEMORY_DATABASE_URL`, required, refused if it names the Core database). Each has its own pool, migration history and extensions. [memory-database.ts](../src/infrastructure/postgres/memory-database.ts) creates the Memory database on its server if it is missing (with the same credentials, through the `postgres` maintenance database), installs `vector` and `pg_trgm` there and applies `drizzle-memory/`. It does this once per process: a Memory database dropped while the application runs stays unavailable, truthfully reported, until the next start recreates it. The Core migration `0000_extensions` also installs both extensions; it is merged history and stays, but nothing in Core needs them any more.

*Who creates the Memory database.* The application does if it is missing, which needs a role with `CREATEDB`; the Compose role has it. An existing Compose volume therefore needs no manual step: the first start adds the Memory database next to Core and fills it from the Commit Log. A role without that privilege needs a database that an administrator has prepared, because only a superuser may install `vector`:

```sql
create database beliefloop_memory owner beliefloop;
\connect beliefloop_memory
create extension vector;
create extension pg_trgm;
```

The application then needs only to create a schema and tables there, and applies its migrations itself. If preparing fails, it logs `memory_unavailable` with an error code and the SQLSTATE (`42501` is a missing privilege), never a credential. Core keeps working, `/readyz` answers 503 and its `memory` part says what is missing: the database, an extension or the migrations. A missing or invalid `MEMORY_DATABASE_URL`, or one that names Core, stops the start. Core is never used in place of Memory.

*Moving projection storage out of Core.* An earlier branch of T09 added migration `0004_projection` to the Core history. It was never merged and is gone. A local Core database that ran it keeps two inert tables and one journal row; the application starts and works with them and never touches them. To remove them, which is optional and only for a disposable development database: `docker compose exec db psql -U beliefloop -d beliefloop -c "drop table if exists projection_documents, projection_indexes; delete from drizzle.__drizzle_migrations where created_at = 1797840336168;"`. Nothing does this automatically. The [isolation tests](../tests/integration/memory-isolation.test.ts) check that path.

*A kept Memory database and another Core state.* A generation records only the watermark it reached, not which Core it came from. If the Commit Log does not hold the commit at a generation's checkpoint, as after a reset or restored Core with fewer commits, reads report the index `not_ready` ("…which this Belief Space does not hold"), the wait does not count it as caught up, and the next sync ignores it, builds a new generation from this Core and activates it, writing only to Memory. An outage of the Commit Feed stays an error and never triggers a rebuild. A different Core that has already passed the old checkpoint cannot be told apart. So after pointing `DATABASE_URL` at another Core, run `bun run start rebuild-memory` or drop the Memory database.

<a id="cognitive-data-contract-agreed-design-executable-schema-pending"></a>

## Cognitive Data Contract

Defined in [belief.ts](../contracts/cognition/belief.ts) and [source.ts](../contracts/cognition/source.ts). Product semantics: [product.md](product.md) §2–5. This is not a storage schema.

- `Belief` is one complete immutable revision; identity and head are managed by Lifecycle. `BeliefDraft` is a derived input shape, not another domain entity. Role outputs request mutations; only Lifecycle assigns committed ID/revision/time. State-transition and batch rules are in the Mutation Contract below.
- Four nonempty natural-language dimensions; unknown scope stated explicitly. Kind is fixed across an identity's revisions. Human confirmation of an inference produces a separate concrete assertion, retaining the original inference; new checked evidence creates a new Observed identity; a new assertion creates a new Asserted identity. Their four dimensions and original basis are immutable in the POC. Dream may retire explicitly superseded items. Correct a misclassified kind with a new identity and a traceable retirement, not a rewritten history.
- References are embedded value objects, not stored entities/relationships. `B-014@2` is the display shorthand for an exact BeliefRef; never resolve it to a moving head. SourceRef points to one immutable capture, optionally a verifiable text line locator in those bytes, such as `L12-L18` (whole-source bytes for binary or unsupported formats; no fabricated precision). Source ID is the snapshot identity, not the upstream URL or content hash; new versions can yield new IDs; byte deduplication must preserve independent provenance. No bucket/path fields in the public Source shape. The raw captured bytes, including structured human feedback with identity, target, scope and response, are preserved separately.
- Basis must be nonempty in evidence (at least one real Source or exact premise), include a checkable reason, resolve exact refs and ultimately trace to Sources without cycles. Observed and Asserted have direct Source evidence; Inferred may use Sources and/or Belief premises. Retrieval similarity and projection relations are not basis or stored cognitive relations. Syntax/shape is checked at boundaries from the same schema; semantic identity, exact-reference existence and lifecycle checks remain owner responsibilities, not an LLM validator.
- Neither role nor UI duplicates canonical schema, revision validation or source resolution. Generated artifacts must not become second editable sources. All admitted cognition and evidence is readable within the shared Space; exact reference, provenance and shape checks are mandatory.

### Initial cognitive contract tests

These refine existing C1/C2/C5/C9/C10/C11/C13 tests; they do not replace or weaken product acceptance. Implement before parallel role development. The contract tests cover CD-01 to CD-07, CD-09 and CD-10. The [cognitive core suite](../tests/conformance/cognitive-core.ts) runs its part against the double and against PostgreSQL. For CD-08, the [memory sync tests](../tests/integration/memory-sync.test.ts) show that a rebuilt projection holds the same heads, revisions and basis references as incremental sync; swapping the storage adapter is not tested.

| ID | Check |
|---|---|
| CD-01 | Four nonempty semantics; explicit unknown scope; no invented domain taxonomy |
| CD-02 | Reject invalid enum values; draft cannot assign canonical fields; kind stable across revisions |
| CD-03 | Text, image and binary Source round-trip preserves bytes and hash |
| CD-04 | Reject missing/empty evidence basis, nonexisting references and ungrounded claims at the structural boundary (not subjective truth scoring) |
| CD-05 | Revise a Belief; exact old ref resolves to unchanged old record |
| CD-06 | Source cannot mutate in place; same upstream location can have successive snapshots with retained provenance |
| CD-07 | Reject cyclic premises; recursively recover actual evidence |
| CD-08 | Swap storage adapter/rebuild projection without changing canonical references |
| CD-09 | Feedback forms a concrete assertion; does not change a prior Observed record or convert its kind |
| CD-10 | Reject fabricated Source/Belief references and invalid locators from any caller; resolve admitted evidence through Trace |

<a id="mutation-contract-approved-executable-contract-pending"></a>

## Mutation Contract

Defined in [mutation.ts](../contracts/mutation.ts). The sole public write boundary is `LifecycleManager.commit(batch, context)`. The trusted execution context binds the actor, and the Lifecycle Manager owns validation, state changes, IDs, transactional ordering and persistence. `ActorRef` comprises a kind and ID: Provider, Investigator, Dream, Skeptic, Distiller or human/external attribution. Human/external input writes only through Provider.

**Why.** A retry after a lost response asks whether the same write succeeded. A revision conflict means another writer changed the claim under consideration. Automatically retrying against the new head could erase a scoped exception that the original author never saw. Report the conflict and follow the role policy. Dream skips until later maintenance; a genuinely new decision receives a new operation ID.

- Revise supplies a full next draft, with an exact expected revision; one operation per existing identity per batch. Retire appends a revision preserving the prior claim, scope and basis, recording its retirement reason; a create/revise draft cannot set retired directly. Reinforce and semantic merge in this POC apply only to Inferred under Dream. No temporary intra-batch premise references; basis refers to already committed revisions.

| Trusted actor kind | Create | Revise | Retire |
|---|---|---|---|
| Provider | Observed, Asserted | None | None |
| Investigator | Inferred | None | None |
| Dream | Inferred | Inferred only | Existing Observed, Asserted or Inferred when supported |
| Skeptic | Open Inferred paired with a feed-only Review in the same durable judgment | None | None |
| Distiller | None | None | None |
| Human/external | Through Provider | None | None |

`findForbiddenWrite` holds this matrix, and Lifecycle applies it to every batch together with exact refs. The trusted application boundary also checks Skeptic's paired intent and adopted evidence. `Forbidden` denotes a role-disallowed action, without a user-level visibility branch. Observed/Asserted may coexist when semantically equivalent; new evidence or a changed declaration creates a new identity, and only Dream can retire the superseded claim.

- **Source admission (M2 → M1, C1/C13).** Only trusted Provider calls can attach prepared captures. M2 maps one nonempty PreparedIngestion to one batch with its sources and an ordered create per draft. A valid zero-draft result bypasses commit. Validate SourceRefs against stored snapshots or this batch's prepared captures. Reject duplicate snapshot IDs, invalid locators, unreferenced captures and non-create Provider mutations. Persist bytes and metadata inside the same Unit of Work as revisions. Include source identity, metadata and byte digest in request equality. Recover a committed operation before checking whether its snapshot ID already exists.
- Atomic transaction: validate exact refs, basis and stable kind, compare expected heads, write immutable revisions, advance heads, record operation idempotency, increment a transactional Space watermark and append the Commit Log/outbox. A sequence allocated before commit is not sufficient for commit order. Return ordered before/after refs matching operations. No LLM or remote I/O held in the write transaction. Validate exact premise revisions exist, not that they are still current; expected-head checks apply only to mutation targets. An inference based on a historical revision can be committed and later reconsidered. No read-set/latest-premise rejection or synchronous dependency cascade.
- **Order of checks.** The schema and the trusted actor answer first. Then, under the counter lock, Lifecycle looks the operation up before it judges anything else: the role matrix, captures, targets, conflicts and basis follow. **Why.** A late retry must get its original commit although its target moved on or its snapshot ID exists by now, and a changed payload must be a mismatch whatever else is wrong with it.
- **Failures.** A commit that the store could not answer returns Unavailable, also when the connection was lost at the commit itself. Any other failure of the store is a defect and rejects. A rejection is never an uncertain write, so a caller cannot retry a defect as if it were an outage.
- Discriminated success with Commit or typed Invalid, Forbidden, Conflict (current head), IdempotencyMismatch, Unavailable. Same operation ID and identical committed request returns the original result; different payload fails. Retry uncertainty with the same operation ID; on target conflict report it to the role; Dream skips until later maintenance; never force automatic semantic retries. Never silently rebase a semantic change. No hard delete or semantic arbitration.
- Transaction adapter/Unit of Work obtains a connection, binds transaction-local repositories, commits or rolls back, and releases resources. This is a narrow persistence boundary, not an ORM change tracker or a new domain module.

**Verification (C5,C13):** atomic rollback on any failed op, expected-revision race, immutable old refs, duplicate retry and mismatched payload, monotonic concurrent commit order, invalid premise/kind and forbidden role-write rejection, retired-only reason, immutable Observed/Asserted semantics, Inferred-only merge, PostgreSQL integration with competing connections.

<a id="cognitive-read-contract-approved-executable-contract-pending"></a>

## Cognitive Read Contract

Defined in [read.ts](../contracts/read.ts). One logical `search`, `get` (exact canonical revision, formerly called inspect) and `readSource` for all consumers. Search supports natural language, optional scope/limit (default 10, maximum 50) and explicit include_retired. Canonical get returns the requested revision and current head ref, never substitutes the head; source reads return raw bytes or a bounded representation with coverage. Neither get nor source reads need a projection implementation. Exact lookups (including commit/judgment/review by operation) return Ok or NotFound, without per-user visibility branches. An outage rejects with an error instead of looking like NotFound. A reference that no record can have is NotFound. Only a line feed ends a line. Nothing after the last line feed is not a line, so an empty capture has none.

Search-capable projections implement an internal search port; the composition root configures the default set. The Cognitive Interface queries that set in parallel within budget, deduplicates exact refs, and uses simple fixed quotas or rank fusion (not arithmetic on incomparable raw scores). The Agent sees one aggregate search, not N copies. A Projection may also expose an individual retrieval path as an optional capability when it serves a different need, such as exact identifiers or paraphrase. Optional native-only projections need not implement search. Preserve per-projection contributions, readiness, coverage, partial failures and original native results in Trace. POC can use one useful projection.

**Implementation.** [interface.ts](../src/modules/memory/interface.ts) is that interface. `get` and `readSource` go to M1 unchanged. Search asks every configured projection, keeps each answer as it came, fuses the hits by reciprocal rank (k=60) and checks every fused hit against M1 before returning it: a hit without a canonical revision is rejected, a hit whose current head is retired is dropped unless retired Beliefs were asked for, and a hit that is no longer the head stays but is named as such. Each of these is stated in the limitations of the answer that gave the hit. A projection that cannot answer contributes `not_ready` with no hits, and nothing scans in its place. A cancelled read, invalid input or an unknown capability rejects. Optional capabilities are discovered with `listCapabilities`; each projection describes its own (Hybrid's are listed under [Hybrid Memory Projection](#hybrid-memory-projection)), and their hits pass the same check.

**Why.** The Agent should spend its context on reasoning, not choosing among identical tools. A graph path and vector score are different kinds of retrieval context, not calibrated cognitive truth. Expose genuinely different native abilities with `listCapabilities()` / `invoke(capability, input)`; validate descriptors and outputs using shared schemas, exact refs and budgets. Similarity, paths and clusters guide exploration but are not evidence of a conflict; no mandatory contradiction-search algorithm. Record exact historical refs; no claim that every relevant belief was recalled.

**Stable operations and optional capabilities.** Four layers, kept apart:

- **Stable Cognitive Interface operations.** `search`, `get`, `readSource`, `listCapabilities` and `invoke` are the contract every consumer may rely on.
- **Optional self-describing capabilities.** A Projection owns its implementation, storage, synchronization, checkpoint and capabilities. Each capability carries its name, description, input schema, result semantics, usage instructions, limits and availability in its descriptor and result envelope. Usage instructions for a tool belong to the Projection that exposes it, never to a consumer. A capability may be absent, lagging or unavailable, and says so.
- **Generic Harness methodology.** A role's Harness states objectives, budgets, evidence requirements and termination. It names no optional capability, parameter schema, call order, channel weight or private `native_context` field. See [Investigator](#investigator).
- **Agent-selected runtime actions.** The Agent discovers what is available in each run and chooses what to call. Adding, replacing or removing an optional Projection changes the descriptors it sees, not the Harness.

Evaluation code may inspect implementation-specific diagnostics when it tests that implementation. Keep that logic outside the generic Harness.

### Projection sync and freshness

**Why.** Waiting indefinitely can stall unrelated investigations, while reading immediately can miss a new change. Runtime waits at most a configured duration for the selected projection(s) to reach the Work Unit's minWatermark; start earlier if ready. On timeout proceed with whatever state is available. Report actual checkpoints, coverage and unavailable projections in Trace; do not defer repeatedly, perform an extra canonical scan, or treat unavailability as an empty search. `ProjectionMonitor.waitFor` is that one wait. It returns the progress it saw, and Runtime records the answer in the run. A projection that cannot answer contributes `not_ready`, so a role can leave the Seed unresolved instead of reporting no finding.

`waitFor` waits only for the projections that search queries. A disclosed projection, such as cluster membership, is reported as it was and never waited for. A projection counts as caught up when it is not `not_ready` and its checkpoint has the watermark. A read never waits: its answer carries the checkpoint it used, and says when the Commit Log has commits after it. The [tests](../tests/integration/memory-freshness.test.ts) cover core 102 with clusters at 90 for a unit at 100, core 99 after the wait, an unavailable projection and progress that moves between two recorded reads.

### Hybrid Memory Projection

One M3 adapter behind standard Search. Fuse lexical candidates (pg_trgm), exact cosine neighbors (pgvector) and reference neighbors (basis references, read with SQL in the same snapshot; no Graphology). Resolve embeddings through the [configured model profile](#model-profiles). Default to local CPU embeddings via Transformers.js, Xenova/multilingual-e5-small, quantized weights, 384 dimensions, mean pooling, normalization and the same `query: ` prefix for symmetric comparison. Persist a vector-space fingerprint covering backend, model revision, dimensions, pooling, normalization and preprocessing. Pin one profile for both indexing and query encoding. Reject incompatible vectors. On a fingerprint change, build a separate index, replay changes through the required watermark and switch query encoder and index together. Until ready use the prior compatible pair if permitted, otherwise report partial coverage or unavailability. A key rotation alone requires no rebuild. The pilot does not validate this Bun port or ranking parity.

- **Core.** Stage embeddings outside transactions. Persist index updates and progress, then publish readiness only once the graph has applied the same contiguous prefix. During partial application expose the last complete view or mark unavailable. The graph is the basis references stored beside each indexed head, so it always has the index's own prefix and needs no rebuild after restart.
- **Cluster.** Recompute connected components periodically on a captured graph at W. Louvain was evaluated and not adopted; see *Clusters* below. Publish memberships and W together. Treat this as an optional capability with its own checkpoint in the existing result envelope. When included in a combined result, expose its W in `native_context` and disclose stale or missing coverage. Never report the core cursor as cluster progress.
- **Live reads.** A unit at 100 may see core 102 and cluster 90, then core 106 and cluster 104. Record both calls. A core at 99 after the configured wait may still serve available results; record 99 and the limitation. No run-wide snapshot, no premise freshness retry and no promise that a later run will repair a miss. Evidence binds to the exact revisions adopted, even when results move between calls.
Consume the full internal Commit Log in watermark order; apply idempotently, advance the continuous checkpoint only on success. Rebuild from a consistent canonical snapshot W plus replay after W. All admitted data shares the Space; no commit-feed visibility filters. Runtime owns the bounded wait once before execution. Readers report actual progress and availability on every read. Absence is not proof; inspect exact refs. No global snapshot or equal progress guarantee.

**Implementation.** [src/modules/memory](../src/modules/memory/index.ts) holds the projection, the sync and the clusters; [projection-store.ts](../src/infrastructure/postgres/projection-store.ts) stores them in two tables of the Memory database ([memory-schema](../src/infrastructure/postgres/memory-schema/projection.ts), migration `drizzle-memory/0001_projection`). Nothing in Core references them.

- *A generation is one vector space.* `projection_indexes` holds one row per generation with its `VectorSpace`, its checkpoint and whether it is the active one. `projection_documents` holds the current head of each Belief per generation: the text of its four dimensions, its state, the premises and capture IDs of its basis, and its vector as `real[]`, cast to `vector` only when compared. The table therefore does not depend on the extension. A vector of another dimension is refused on write, and a query vector is compared only with a generation of its own space.
- *Sync.* `catchUp` embeds commit by commit outside any transaction, then writes the documents and moves the checkpoint from its old value in one transaction. A redelivered or older revision never replaces a newer one, a write from a stale checkpoint changes nothing, and an embedding failure applies the commits before it and stops there. Two processes can sync the same generation. The application runs it every second in `serve`, and `bun run start sync` runs it once. Sync reads only the Commit Feed and canonical snapshots of Core and writes only the Memory database.
- *Cutover.* When the configured space has no generation, sync builds one from a snapshot, replays the log after it and only then makes it active, deleting the others in the same transaction. Until then the old generation serves lexical and neighbor candidates as `partial`, or in full if an encoder of its space is configured as permitted. `rebuild` builds a fresh generation of the same space the same way; `bun run start rebuild-memory` runs it once. Dropping the whole Memory database is also safe: the next start creates it, and the first sync rebuilds it from Core.
- *Ranking.* Each channel offers twice the requested limit. The five best lexical and cosine candidates seed one hop along basis references: premises, dependents, then shared captures. A neighbor ranks just below the candidate it was reached from, so proximity alone never lifts it above that candidate. Lexical matches need a pg_trgm word similarity of at least 0.3. The cosine channel has no threshold, so in a small Space every head appears in it: relevance is in the rank, not in membership. `native_context` keeps every channel's rank and score and the fused order.
- *Capabilities.* Beside search, Hybrid offers four optional capabilities through `listCapabilities` and `invoke`. Each descriptor says when to use it, its input schema, what its result and scores mean, its limits and when it is unavailable, so an Agent can choose among whatever is listed at runtime. `memory.semantic_search` and `memory.lexical_search` run one channel of search on its own, with the input of search (`text`, `scope`, `limit` 1–50, default 10, `include_retired`): the same active generation, encoder and pg_trgm threshold, `limit` candidates, no neighbors and no fusion. Lexical never embeds. Semantic embeds the query in the caller's `CallScope` and answers `not_ready` with no hits when the query cannot be embedded or the index holds another vector space; nothing else is scanned in its place. `memory.neighbors` (`ref`, `limit`, `include_retired`) follows one hop of basis references from an exact indexed revision; a revision that is not the indexed head expands to nothing and says so. `memory.cluster` (`ref`, `limit`) lists the other members of its connected component at the cluster checkpoint. Each answer carries the checkpoint of the snapshot it read, coverage and limitations, and `native_context` holds each hit's rank and score. Hits pass the same check against M1 as search hits. `createMemory({ capabilities })` offers a subset; search is the same with any subset.
- *Clusters* are kept in memory and published with their checkpoint, so after a restart they are `not_ready` until the first refresh. The application refreshes them on the first sync tick that has an active generation, then at most every `clusterMs`; a failed refresh keeps the last publication, is logged once per run of failures and blocks no search. Search returns them as a separate answer with labels only, and says when they are behind the searched index. Labels and `memory.cluster` expansion are keyed by the exact revision: a revision newer than the cluster checkpoint has no label and no members until the next refresh. Membership is a lead for what to read next, never evidence.
- *Cluster method.* Connected components over premise links and shared captures. Louvain over weighted premise, shared-capture and nearest-neighbor edges from the stored vectors was evaluated at `bc7e667` (PR #51) and not adopted: on the joint publishing-defaults corpus the nearest-neighbor slots went to siblings of the same capture, so the S-04 heads never linked to S-02 or S-03, and expansion found no more relevant refs than components did. Left for T12/T13: a neighbor rule that reaches across captures, or a floor and k tuned on a labelled corpus, and a bounded nearest-neighbor pass beyond 2,000 heads.

**Verification (C3,C11,C14):** exact historical reads, source existence and locator checks, truthful readiness/coverage, native context and ref validation, ordered retry/checkpoint and rebuild, different lag rates, bounded wait and usable stale reads, bounded search. POC one real useful projection plus a minimal second capability/lag test adapter, not several full frameworks. The [memory integration tests](../tests/integration/memory-sync.test.ts) run these on PostgreSQL with simulated encoders; `bun run eval:retrieval` runs the [retrieval cases](../evals/retrieval/fixture.ts) with the configured profile.

<a id="runtime-and-runner-approved-executable-contracts-pending"></a>

## Runtime and Runner

Defined in [execution.ts](../contracts/execution.ts). Runtime is a deterministic cognitive scheduler. Provider owns external trigger acquisition (PR webhook, doc listener, initialization, human feedback); the provider may request durable dispatch of its own work. Runtime never maps external event formats to providers. Providers can execute their own fast intake directly; reliable Runtime dispatch is optional, not a mandatory hop.

### Lifecycle and trigger policy

**Why.** A PR listener knows which upstream change matters and which revision to capture. Moving that choice into Runtime would require editing the scheduler for each new source. Scheduling investigation from committed changes gives all Providers a common starting point, at the cost of waiting for admission to finish.

1. Receive provider dispatch request, committed external delta, or internal manual/scheduled cognitive trigger.
2. Decide eligibility using deterministic policy (not semantic judgment); batch eligible committed external seeds by count OR time.
3. Persist dispatch with target service, its existing typed input/reference, causal events, remaining budget, stable identity, state and retry progress. A Work Unit contains its own minWatermark; the private dispatch payload can retain inputs for recovery without a separate Work Unit entity.
4. When eligible, respect concurrency and the bounded freshness wait and invoke a module service through Runner; wait for actual completion, not mere request acceptance.
5. Record result; committed mutations independently enter projection sync and later scheduling. Do not route cognitive payloads from one module's return value to the next.

| Signal / origin | Investigator | Dream |
|---|---|---|
| Provider commit (including concrete feedback and initialization) | Batch changed refs; confirmed feedback is an ordinary change without a trigger of its own | Eligible maintenance candidates |
| Investigator or Skeptic commit | No immediate automatic re-investigation | Eligible maintenance candidates |
| Dream commit | No automatic re-investigation | No immediate self-trigger |
| Scheduled or manual maintenance | No | Bounded work |
| Manual investigation | Explicit seeds | No |

All commits synchronize projections. Maintenance chooses bounded dirty/sampled candidates from prior progress, not all beliefs. For durable external investigation dispatch, commit consumption progress and admission preserve causal inputs and restart recovery. Dream is best-effort: a simple per-strategy in-memory cursor and bounded re-read after restart are acceptable; no separate durable Dream queue/checkpoint recovery protocol. Internal dispatch data is not a shared Task contract. Recover pending/interrupted activity with bounded retries with the remaining allowance (including zero) and stable mutation operation IDs. At-least-once attempts, idempotent effects, not exactly-once execution. If a prior attempt already committed, recover its result instead of blindly recomputing under the same ID. Prefer a single final atomic batch per bounded cognitive run in POC.

**Dispatch implementation.** [runtime.ts](../src/runtime/runtime.ts) runs in the application process. There is no queue server.

- *The commit feed is the queue of waiting seeds.* Each poll reads the feed after the stored cursor, so nothing is remembered between polls. A batch is flushed once 100 seeds wait or the oldest has waited 30 seconds, and it holds whole commits. One transaction moves the cursor and stores one `dispatches` row per unit of ten seeds. It does nothing if another process moved the cursor first. Only Provider commits give seeds. The cursor passes other commits, but never a seed that waits.
- *A task ID follows from its batch*, for example `investigate-42-1`, so a repeated flush cannot create a second task. The caller of a manual investigation chooses the ID, and the same ID continues the same task. For a task that Runtime stored, `investigate` takes a claim like a worker and accepts only the stored seeds.
- *A claim is a lease.* It lasts longer than the deadline of one attempt, so a healthy owner never loses it and renews nothing. Every later write names the claim. An owner that wakes up too late cannot change the task, start a model call that costs, or record a judgment.
- *Runtime alone completes a Judgment.* The Investigator investigates its seeds and records one Judgment, and its work ends there. Every attempt looks for a recorded judgment, asks the Investigator only if there is none, and then [completes what is recorded](../src/runtime/finish-judgment.ts): one commit through Lifecycle under the original actor, causes and operation ID, if the judgment creates anything, and then publication through the Review Desk. A rejected commit publishes nothing. A crash after the commit is made up for by the next attempt without another inference, and both effects go by the operation ID, so neither repeats. An attempt without a recorded judgment fails.
- *Budget and identity come from Trace.* Each run records its invocation at its start. A retry gets the original actor and causes and what all earlier runs left of the original allowance, which is never more than the original. So the run with the largest recorded allowance holds the original invocation, whatever clock stamped it or however its ID sorts. Only the Runner records the start of a run, as its first event; the trace a role gets refuses another one. Model calls and tokens of all runs are subtracted from it. A changed configuration gives a retry nothing new except the deadline. Whether a call costs follows from the model that it recorded, not from the profiles of today. There is no second ledger. This assumes that concurrent first attempts at one task ID use the same inputs and budget settings: two manual `investigate` processes that start the same unmanaged ID on an empty history with different limits leave the larger one as the original. The POC accepts this and adds no coordination.
- *A model call is admitted before it is sent.* The Trace record of its start is written in one short transaction under a lock on the task. The transaction checks that the attempt still holds the task and counts such starts in all its runs against the same original allowance as a retry. At its limit it refuses the call, so of two attempts that see the last call left, only one spends it. The judgment is recorded under the same lock and check. No transaction stays open during the call.
- *Retries end visibly.* An attempt has a deadline of three minutes. A retryable failure is tried three times, with delays of one, two and four minutes. After that, one closing pass may finish a recorded judgment. It is recovery only: it never asks the Investigator, so it is not a fourth inference attempt. Otherwise the task ends as `failed`, and its row and Trace give the reason. Nothing retries a failed task by itself: an operator runs `investigate` with its ID and seeds to finish a recorded judgment, and a new ID starts a new one.
- *Some stops are not failures of the task.* A shutdown gives the claim back without using up an attempt. So does `misconfigured`, for example a wrong or rejected model key. It also stops this process from claiming until it is restarted, because every other task would fail in the same way. Evidence still comes in and waits as pending tasks. The `dispatch_halted` log names the failure category, its fixed reason, the profile, provider and model, and the action: correct the startup configuration and restart. It never holds a key or a provider answer. Nothing probes or reloads the configuration. Rate limits, timeouts and unavailable providers take the normal retry path.
- *Without an Investigator nothing is consumed.* The application says so at the start, and evidence waits in the feed.

**Why.** A separate table of waiting seeds would repeat the feed and could disagree with it. A stored budget would be lost with the process that should have written it. Trace already holds every call before the vendor gets it.

### Runner and service calls

```ts
// Runtime / CLI / test calls the same application service:
await runner.run(invocation, ctx => investigator.investigate(input, ctx))
```

**Why.** CLI, tests and scheduled work need the same cancellation and tracing behavior. Wrapping a typed call lets them share that behavior without maintaining a second payload schema for every service. The trade-off is that recovery must rebuild the call from durable inputs.

Invocation state contains stable task/dispatch ID (same as operation ID for one durable judgment and at most one atomic commit), `causes: OperationId[]`, trusted actor and remaining budget. No stored rootId/causeId; Trace derives roots by following causal operation IDs. A Run has its own attempt ID, trace, cancellation/timeout and allowance. Runtime owns retry/concurrency; Runner cooperatively enforces execution limits. An operation that ignores its signal is abandoned after a grace period: its run is closed, so it can record nothing and start no model call, and what it still commits has the same operation ID. Module-specific inputs remain on the existing typed service contracts, and minWatermark appears only in the Work Unit. Runtime reconstructs calls from private dispatch records on recovery. Zero remaining tokens still permit deterministic recovery/publication of a recorded judgment without new model calls. Operation causes describe triggers, not adopted evidence.

### Dependency injection and resource lifetime

**Application-scoped Services + Execution-scoped State + Explicit Dependency Injection.** A composition root (handwritten TypeScript, akin to generated Go Wire wiring) creates adapters and service instances, then injects concrete dependencies via constructors or explicit factory functions. Logical module boundaries need not be separate services. Default one reusable, concurrency-safe instance per application process; a non-reentrant implementation may use an explicit factory. No mutable global run state, dependency reflection, Service Locator or generic DI container.

[composition.ts](../src/composition.ts) is that root. The server, the CLI, the tests and `bun run simulate:dispatch` all use it. It starts nothing by itself. `compose(config, options)` takes `config.databaseUrl` (Core) and `config.memoryDatabaseUrl` (Memory) and opens one pool for each, closed together on shutdown. Core must migrate or nothing starts. The Memory database is prepared at the start too, but if that fails the application starts without it, logs `memory_unavailable`, and every projection tick tries again. Core cognition never depends on Memory: commits, exact reads, Trace and dispatch keep working, and search reports the projection as `not_ready`. `/readyz` answers 200 only when both are ready, and its body says which is not: `core` (reachable) and `memory` (reachable, `vector` and `pg_trgm` installed, migrated). `bindServices` adds what other modules still owe: Investigator and Review Desk. The projection monitor is M3's unless a test binds another one.

**Why.** If only Investigator needs a sandbox, adding it to the shared run context couples every caller to its lifecycle. Injecting a factory keeps that cost local and allows concurrent runs to use isolated sandboxes. The consuming operation must handle cleanup even on cancellation.

| Lifetime | Construction and disposal responsibility | Examples |
|---|---|---|
| Application | Composition root; close on shutdown | DB pool, SourceStore, model gateway, source/repository adapters, stateless services and factories |
| Execution | Runner supplies run context; module/assembled operation owns its private resource factory and cleanup | Agent session, sandbox, temporary workspace, cancellation |
| Transaction | Persistence adapter / Unit of Work; short transaction and release | Transaction-local database session/repositories |
| Transient | Caller when needed | Pure builders or local helpers |

Inject instance for long-lived shared resource; inject factory for per-call resource. Module author specifies dependencies, composition root chooses implementation, module uses and releases temporary resources (including on error). Do not force module-specific resources into ExecutionContext or Runner; never hold a DB transaction across model calls. Concurrent workers share Services, not Agent sessions, mutable state or database transaction sessions. Cognitive roles query via Cognitive Interface and mutate via Lifecycle, not directly via canonical repositories.

### Independent execution

Every cognitive module must be independently executable, testable and replaceable without requiring the full Runtime or unrelated cognitive modules to run. Application ports are the same for automatic, manual/CLI and test invocation. Compose real or test adapters through the same root; do not bypass the canonical boundary. Deliver at least one runnable acceptance fixture per module. Provide a one-command local environment startup (and per-module run entry) when code lands; starting the system makes services ready, it does not fabricate investigations. Listeners and sync background loops start where needed.

**Verification (C13,C14; module acceptance):** quantity OR time, no lost dispatch after restart, no self-trigger, concurrent runs with isolated state, bounded retries/cancellation, bounded freshness wait and actual checkpoint, real mutation idempotency, same service entry via CLI/test/Runtime, one independently runnable fixture per module, end-to-end causal trace. No exactly-once Dream execution requirement. The dispatch part is covered by the [dispatch tests](../tests/integration/dispatch-recovery.test.ts), with a real PostgreSQL and killed processes, but with a simulated Investigator.

<a id="provider-contract-approved-executable-contract-pending"></a>

## Provider Contract

Defined in [ingestion.ts](../contracts/ingestion.ts). `prepare` also takes the ExecutionContext, because a model-based Provider needs its budget, trace and cancellation. Provider owns the trigger and the entire source-to-draft interpretation, including its prompt/Harness. Listener, collection and interpretation are logical steps, not mandatory separate interfaces or services.

- Capture approved shared source bytes/version/coverage and prepare zero-to-many atomic drafts in memory. Existing structured input can use deterministic code; unstructured input can use a single schema-constrained LLM call (POC default) or provider-local Agent Harness. Validate the whole output, including real references/coverage. Failed, refused or truncated extraction is not an empty success. A legitimate zero-draft result is a no-op with no orphan source.
- Invoke the existing Lifecycle atomic admission boundary: one short database transaction persists new source bytes/metadata, draft creates, heads, idempotency, and ordered commit; any failure rolls back all. No durable staging/ingestion table, no object-store compensation or DB transaction spanning a model call. One signal is an independent atomic unit; other signals can prepare concurrently under bounded backpressure. Provider creates Observed/Asserted only, never mutates or semantically searches Belief Space; semantic duplicates and supersession are downstream work. Changed upstream evidence creates a new immutable snapshot.
- Retry transient failures finitely (POC default three attempts total, configurable). Preparation failures re-prepare; known commit rollback can retry already-prepared payload; uncertain commit uses the same operation ID and exact payload or queries the existing committed result, never invents another ID. Permanent failure/exhaustion logs and explicitly drops or leaves input available for redelivery; no partial data retained. Acknowledge/advance upstream only after successful admission or explicit drop. No exactly-once external consumption guarantee and no rollback of model/API costs. After a crash, recover a committed operation or recapture when the source is replayable; prepared memory is not durable.
- Use the [shared Model Gateway](#model-gateway-and-usage-contract) for model-based preparation. Prefer a direct structured call in the POC. Provider owns extraction semantics.

**Implementation.** [ingestion](../src/modules/ingestion/index.ts) (M2) has a Text, a Pull Request and a Human Provider, built by `createIngestion` from Lifecycle, the generation profile bound to `provider`, and a Runner. Each offers `submit` inside a caller's run, which for the Human Provider is the `HumanSignalIntake` port, and `deliver` in a run of its own.

- *One signal, one capture, one operation.* The task ID follows from the signal: location, version, media type, coverage and content hash for text; repository, number, head revision, coverage and diff hash for a pull request; `human-<submissionId>` for a person. The capture time is not part of it. The capture ID follows from the task ID. A redelivery therefore names the same operation and capture, and changed content or coverage names new ones. Every delivery first looks its operation up and returns a recorded commit without a model call. The same submission ID with another snapshot is rejected as `idempotency_mismatch`. Providers never compare meaning across captures.
- *Whole captures.* One complete capture, such as a whole pull request diff, is one Source, one extraction call, at most one repair, and one atomic admission. Nothing is chunked, clipped or summarized. One extraction holds up to 200 Beliefs with up to 12 references each, and asks for the largest output the default model accepts (393,216 tokens; `maxOutputTokens` in the ports for another profile). A delivery has 4 model calls, 500,000 soft tokens and 1,800 s. An extraction that reaches 200 Beliefs is admitted and recorded in the run's Trace as `ingestion.extraction_limit`, which says the Beliefs are not a complete description. An answer over a bound fails the schema and gets the one repair; a cut-off answer (`truncated_output`) and a request over the Provider profile's `maxRequestBytes` of 1 MiB (`invalid_input`, before the call) fail visibly and write nothing. The size of a repair counts the source, the schema, the earlier answer and the problems, so a repair can be too large when the first call was not.
- *Interpretation.* One schema-constrained call sees the numbered lines, the metadata and the coverage, and describes the capture faithfully: every independently verifiable fact, including conditions, exceptions, defaults and fallbacks, data transformations and execution semantics, one per Belief, each with the context it needs. The Provider does not judge importance, relevance, conflict, dependency or whether something deserves investigation. A Text Provider may create Observed or Asserted Beliefs, a Pull Request Provider Observed only, a Human Provider Asserted only. Low confidence enters as Open, the rest as Held.
- *Grounding.* Each draft cites lines with a quote that must be one contiguous excerpt of the cited lines after whitespace normalization. Only a line marker may be left out: the `+`, `-` or ` ` of a line inside a diff hunk, counted from the hunk header, or the `>` of a conversation line. Inside a diff a quote may also follow one version of the code: the code before the change (` ` and `-` lines) or after it (` ` and `+` lines), each of which is real contiguous text. A quote therefore cannot skip a negation, condition or exception, and separate passages, such as two hunks, need separate references. The quote is checked and then dropped; the locator stays. An answer that fails the schema gets one call for a whole new answer. An answer with grounding problems gets one call that is shown the problems and the numbered lines around them, and corrects or withdraws only the Beliefs with a problem; the others stay exactly as they were. A refusal or a cut-off answer gets no repair. What a Belief costs that is still not grounded after that repair depends on the Provider, see the next point.
- *Partly grounded extractions.* A Text or Human delivery fails as a whole when one Belief is still not grounded, names the problems and writes nothing. A Pull Request delivery omits only the Beliefs that are still not grounded or that the repair withdrew, checks the others once more and commits them with the complete Source in one operation. This holds only for complete answers: a cut-off, malformed or incomplete answer or repair, a repair that names other Beliefs than it was asked for, a lost model call and a failed commit still fail the whole delivery. So does a pull request without a single grounded Belief, which is never reported as `empty`. The run's Trace records `ingestion.grounding`: the number of candidates, initially valid, sent to repair, corrected, withdrawn, rejected and accepted ones, and the number and reasons of each omitted candidate. **Admitted therefore means that what was committed is grounded, not that the description is complete.** A redelivery of an admitted pull request recovers the same commit and does not add what was omitted.
- *Retries.* The gateway alone retries model transport failures. Admission retries an uncertain commit up to three times in total with the same payload, then looks the operation up. Every model call and Lifecycle call is recorded in the run's Trace.
- `bun run eval:ingestion` evaluates it with the real model on the synthetic diffs of [publishing-defaults](../evals/publishing-defaults/README.md) and the [human submissions](../evals/ingestion/human-signals.json). `bun run eval:provider-dify` evaluates the Pull Request Provider on [pinned public pull requests](../evals/provider-dify/README.md), with `--set complete` on whole diffs.

**Deferred until an end-to-end evaluation asks for it.** Building locators and exact quotes in code from the model's selection; fewer model-written fixed fields; a smaller repair request; splitting large sources; redelivery that fills in omitted Beliefs; and a check in code that a short human answer also cites its question. The grounding check proves that a reference resolves to the quoted words. It does not prove that those words support the claim.

**Verification (C1,C2,C9,C13):** binary/text snapshots and 0/N drafts; reject malformed/refused/truncated results and invalid refs; simulated source/draft write failure leaves no partial source/Belief/commit; retry identical operation; independent parallel signals; bounded model calls.

## Model Gateway and Usage Contract

M7 wraps individual AI SDK calls. The role supplies instructions, schemas, allowed tools and next-step decisions. Validate outputs before tools or writes. Disable hidden SDK retries (`maxRetries: 0`). Gateway makes at most three physical calls for one request and retries only transient provider and network failures; all physical calls count. The public contract defines errors (including malformed, refused and truncated output) and resource limits. Role Harnesses own semantic repair: a malformed or truncated result may get a single targeted repair if budget permits; refusal is not retried. Report exhaustion and unknown usage. Check max model calls, deadline, soft remaining tokens and per-request size before each call.

### Model profiles

Model names in examples are defaults. Resolve named profiles once in the composition root and inject narrow generation or embedding capabilities. Keep two independent defaults (generation and embedding) and optional per-role generation overrides. No new registry, routing service or model fields on Belief. M3 owns vector compatibility. M7 owns clients, credential resolution, limits and usage. Roles own their Harness.

[models.yaml](../models.yaml) holds the server configuration. This example shows every adapter:

```yaml
profiles:
  standard: { adapter: deepseek, model: deepseek-flash, keyEnv: DEEPSEEK_API_KEY }
  extraction: { adapter: deepseek, model: deepseek-flash, keyEnv: DEEPSEEK_API_KEY, maxRequestBytes: 1048576 }
  expert: { adapter: openai-compatible, provider: "<short-name>", baseUrl: "<approved-endpoint>", model: "<model-id>", keyEnv: EXPERT_API_KEY }
  local: { adapter: transformers, model: Xenova/multilingual-e5-small }
  remote: { adapter: openai-compatible, provider: "<short-name>", baseUrl: "<approved-endpoint>", model: "<embedding-id>", dimensions: 1024, keyEnv: EMBEDDING_API_KEY }
generation: standard
embedding: local
roles:
  provider: extraction
  investigator: expert
```

`provider` separates endpoints that serve a model under the same name, in usage and in vector spaces. A remote embedding fails if the vendor reports any other model name than the configured one, aliases included, because vectors of different models are not comparable. Optional settings are `concurrentCalls` for the process, `maxRequestBytes` per profile, and `tools: false` for a generation model without tool calling. `maxRequestBytes` is 256 KiB unless a profile sets it, and counts the whole serialized request: instructions, messages, tools and output schema. Providers use `extraction`, the default model with 1 MiB, because they send whole captures and a repair sends the capture again with the earlier answer. At 2 bytes per token, which is dense for code, 1 MiB is about 524,000 tokens. With the largest output of 393,216 tokens that stays below the model's context of 1M. The pull requests evaluated so far had about 3 bytes per token. Usage names the profile, so extraction is counted apart from other roles. A local model needs an entry in [local-models.ts](../src/infrastructure/models/local-models.ts), which pins its revision, pooling and prefix.

- Activate only selected profiles. Omit the override to use the default. Switch embedding independently to a compatible local or authorized API backend. A new wire protocol needs an adapter. A model name alone does not imply API access.
- Validate active profiles before use. An invalid configuration stops startup. A missing key does not: what needs it rejects every call with `misconfigured`, and the rest works. Check tool calling and structured outputs for Investigator, vector dimensions and finite values for embeddings. Fail the affected capability explicitly on unsupported settings. Never silently downgrade or send local content to a remote fallback. Provider clients do not follow redirects, because a redirect could take the content to another host.
- Bind the selected profile for the run. Resolve secrets only on the server. Never include keys in prompts, client config, logs or Trace. Use the provider-qualified model identity for accounting. Capture actual model revision when available. Record embedding usage as reported, without inventing missing counts.

### Metering

Defined in [model.ts](../contracts/model.ts). The shared Model Gateway owns adapters, structured output utilities, global concurrency, cancellation, timeouts and hard call/deadline checks. Each role owns its Harness. Transport retries and semantic repairs draw from the same remaining allowance across attempts. Trace aggregates actual physical usage.

- A remote embedding inside a run uses the run's allowance like a generation, retries included. A local model is recorded but takes nothing. Work outside a run, such as index maintenance, has to say so and has no allowance.
- The start of each physical call records the requested model, profile, attempt and stated purpose, so planning and judgment on one model stay apart. The gateway never derives a purpose.
- Attach the actual model and normalized usage to the existing [Trace](#recorded-output-bindings) call outcome, including rejected answers. Use null usage when totals are unavailable. Input includes cache hits and output includes reasoning. Total equals input plus output. Normalize provider counters once. Record counts only for reasoning, never private reasoning text.
- Derive one RunUsage per (runId, model) from distinct physical calls. Count each call ID once, including failed attempts, retries and any model-based compression. Replaying a recorded result adds no call. Missing breakdowns stay null. If a total is unknown, return null aggregate usage and expose the known subtotal and gap through Trace. Omit cost without reliable usage and pricing. Sum per-call estimates using the recorded rate version, time band and applicable categories. A shared call costs once even when many seeds or Reviews link to it. Per-seed averages are estimates.
- Use a soft token budget, shared by calls in the execution and carried across retries. Check remaining tokens before a call and decrement by reported actual usage afterward; per-request bounds, maximum model calls and deadline remain hard execution limits. No token reservation or billing ledger. Some token overrun is acceptable; preserve actual usage (and unknown counters) in Trace. No more model calls when allowance is exhausted, but deterministic recovery is still allowed.

## Investigator and Dream contracts

Defined in [judgment.ts](../contracts/judgment.ts). Both roles take a CognitiveWorkUnit and an ExecutionContext and read through the Cognitive Interface. The Investigator records a Judgment, and Runtime alone [completes it](#runtime-and-runner) through Lifecycle and the Review Desk. A Dream strategy commits through Lifecycle directly. There is no result-routing layer. The work unit is a small transient value object; there is no separate persistent Work Unit entity or ID. Private dispatch may retain the input for restart. The unit's `minWatermark` is an execution constraint only. Reuse the input and the existing Runner/typed service entry, not a new generic executor contract.

### Investigator

Runtime partitions eligible change refs by count per [product §8.2](product.md), with the same batch high watermark for each unit. Every Seed is an independent investigation origin with full Space read access. Grouping may share execution work and context, but adds no semantic relationship. Runner concurrency is independent of unit size. Reuse the Harness definition and allocate fresh messages, candidates, coverage and budget per Run. No conversation state crosses attempts.

**Default Harness (M4).** A work unit shares planning and judgment. Each Seed retains its exact revision, discovery path and outcome; shared planning/retrieval/model calls are execution efficiencies only.

**Generic methodology, runtime capabilities.** M3 ranks candidates for each query. The Harness owns objectives, methodology, context, budgets, permissions, evidence requirements, termination, Judgment validation and Trace. It does not depend on any optional capability existing. The Agent discovers the available capabilities from `listCapabilities()` in each run and chooses how to use them. Guidance stays generic:

- Seek complementary evidence when findings repeat one source, for example the rule that governs the behavior, other implementations or an explained exception.
- Investigate relevant exceptions and alternative explanations, and consider independent sources when useful.
- Keep useful evidence from the same Source, including exceptions.
- Verify adopted evidence through exact `get` and `readSource` reads.
- Report limitations and uncertainty honestly. Missing results never prove that no rule exists.
- Stop when the Seed is sufficiently grounded or its budget is exhausted.

The Harness names no optional tool, parameter schema, call order, channel weight or private `native_context` field. It must work when only the stable operations exist. No source quotas, automatic source exclusions or changes to M3 ranking.

1. **Plan.** After the [freshness check](#projection-sync-and-freshness), perform a bounded initial search per seed. Use one planning call to propose complementary queries about the concrete change, underlying intent and possible dependencies or exceptions. Query hypotheses cannot serve as evidence. Ignore and trace unrequested keys. Fall back to the seed query for a missing plan.
2. **Retrieve.** Use the [Cognitive Read Contract](#cognitive-read-contract) and any optional capabilities the Agent chooses from those discovered at runtime. Interleave query results so one noisy query cannot consume the pool. Downrank near repetitions without merging distinct scopes. Share text once per exact BeliefRef and retain every contributing read, seed mapping and limitation. Compress by selection first. Inspect revisions and Sources when needed. Keep conflicting evidence visible.
3. **Compare.** Give the judge the observations and bounded evidence pool. For each seed request the applicable scope, comparison, exact references, uncertainties and short rationale. Other observations in the batch do not automatically become premises. Validate cited revisions and Source ranges against actual reads for that seed. Explicitly inspect and bind any newly adopted cross-seed premise. Reject contradictions between comparison and proposed action. A difference may be intentional. Insufficient evidence cannot establish agreement.
4. **Check coverage.** Runtime validates the candidate Judgment before durable recording: exactly one Result per requested exact Seed revision, no missing, extra or duplicate input, no invalid targets or evidence bindings, and for a Skeptic its own rules below. A bounded Harness repair may fill missing/invalid entries; when exhausted, explicitly account for each unresolved Seed with reason and no outputs. Covered-with-no-finding is valid, with or without adopted evidence.
5. **Publish.** Each SeedResult owns its own outputs, with individual adopted evidence/read bindings. Assemble one [Judgment](#judgment-and-review-handoff) per unit and record it only after validation. Investigator can create Inferred and propose Reviews; it cannot revise or retire any existing Belief. Independent Seeds can discover the same inference. Preserve actual discovery history, allow temporarily duplicate beliefs and let Dream consolidate Inferred later.

**Provisional tuning.** Start with 5,000 cumulative tokens for one seed or 15,000 for a multi-seed unit, up to seven model rounds including repair, subject to the invocation deadline and [usage accounting](#model-gateway-and-usage-contract). Reserve room for a final answer. Bound tool responses and stop on exhausted budget or stalled discovery. No separate fixed tool-call count. Revisit these starting values against incomplete coverage, missed questions and actual cost on representative inputs.

**Why.** The [tracer bullets](../evals/tracer-bullets.md) found indirect evidence beyond the first search, repeated context and invented task IDs. Sharing retrieval saves input at the cost of possible evidence leakage across decisions. Per-seed validation makes that trade-off testable. Independent runs can still propose semantic duplicates for Dream. Writes remain idempotent without requiring latest-premise checks.

### Dream (best-effort)

One module, independent replaceable strategies (prompts, agents or deterministic code):
| Strategy | Default timer | Goal |
|---|---:|---|
| Deduplicator | 2 min | Merge equivalent Inferred claim + scope and basis; retire redundant Inferred items. Observed/Asserted duplicates may coexist |
| Curator | 5 min | Check scoped supersession/obsolescence; revise Inferred or retire clearly superseded existing Beliefs; preserve Observed/Asserted content and basis |
| Synthesizer | 20 min | Create a useful independently checkable Inferred abstraction; preserve concrete distinct claims |

Each timer/manual call reads a limited increment of eligible changed refs from the existing Commit Log, deduplicates seed refs, quantity-splits using the same work unit/Runner, and uses normal Cognitive Read to find local candidates. Eligible seeds: external and M4 writes; Dream writes do not immediately trigger a new maintenance cycle and may be discovered via later local queries. No global scan, semantic task planner, per-runner offsets, separate maintenance records, durable Dream barrier or coordination service. Each strategy has one simple cursor (in-memory acceptable); no work means no LLM call, skip timer when same strategy already running. Independent strategies and units may run concurrently. Observe/log failures; on target revision conflict skip until later maintenance rather than automatic reinference. Best effort: a bounded recent re-read on restart and occasional skipped/duplicated maintenance are acceptable; no claim every change is processed. Explicit manual runs may select seeds. Keep exact revisions and retire reasons, no hard delete or blind age/low-confidence retirement. No automatic merge across scopes. POC config is editable, not a fixed business invariant.

**Convergence check (C13,C15):** stop external input; finite investigation work drains; Dream ticks without eligible changes no-op, no self-generated recursive investigation/maintenance chain; repeated inference is not independent evidence or reinforced confidence. Measure active count, redundant findings, actual calls and coverage, not a guarantee of semantic convergence. Historical recall is explicit. Test independent bounded runs, no entire-space scan, Inferred duplicates consolidated with ancestry preserved and Observed/Asserted duplicates retained, distinct scopes retained, held-out reuse and trace.

### Optional Skeptic policy

Skeptic is an optional M4 Harness. The [Judgment checks](../contracts/judgment.ts) exist today. Sampling and the Harness are planned and off by default. When enabled, sample at most ten active Observed or Asserted seeds every six hours via bounded indexed seeks. Skip overlapping ticks and empty samples. Reuse CognitiveWorkUnit, Runner, M3, Judgment and M6. Sampling is approximate and gives no coverage guarantee. A timer starts one bounded run. As with Investigator, the role ends at the recorded Judgment. [Runtime](#judgment-and-review-handoff) submits any paired creation through Lifecycle and publishes the question through the Review Desk. Disable independent ticks when testing drain. No internal output schedules another investigation.

**Enforce in code.** Bind the role from trusted wiring. Both M4 roles may create only Inferred Beliefs, with no ability to revise or retire. Investigator may keep an inference internal, ask for review or propose notification. Skeptic can abstain or ask a feed-only question (`board`). It may reference an existing result or propose an open inference only when directly targeted by such a question in the same durable judgment. Each Skeptic output must cite at least two distinct Observed or Asserted Beliefs it actually read. Two revisions of one Belief count only once. `findSkepticProblem` holds these rules, and `recordJudgment` applies them to every Skeptic judgment, so an unpaired create or a notification is rejected before it is recorded. A Judgment cannot express an edit or a retirement, and Lifecycle rejects both. Same-operation replay is idempotent; independent semantic duplicates are acceptable in the POC. Do not add a complex Review matching layer.

**Leave semantics to the Harness.** Compare scope, time, intent and exceptions. A question can concern risk or ambiguity without a proven contradiction. No fourth kind, finding taxonomy or model-assigned authority. Structural checks cannot certify a real conflict. Evaluate false alarms, misses and incomplete coverage separately.

## Distiller

An optional reader alongside Investigator and Dream. Start manually on a bounded snapshot. Group records by similarity, sample representative and varied members, and use the Model Gateway to produce a short topic, claims with exact Belief revision references, and limits. Allow abstention. The grouping and model can change independently of consumers. No extra scheduler, durable queue or generic head framework is required.

Keep the latest result as a disposable derived view in existing storage. A read operation may return Briefs within a token budget. Each Brief must be scoped to its inputs. Drop unsupported references and withhold a Brief if its cited revisions become stale. Record the snapshot, model usage and actual sampled references for inspection. Humans can follow citations to Sources and correct via Teach. Distiller cannot mutate Beliefs, create Reviews or trigger another investigation.

Start with manual Distiller refresh. The only optional background for Provider interpretation is a Brief. Never inject projection tools or Cognitive Read into Provider. Brief use is opt-in for experiments. Missing or unavailable Briefs leave ingestion unchanged. Background can guide attention but cannot substantiate a draft. The [pilot](../evals/tracer-bullets.md#distiller-pilot) tested a snapshot and downstream judgments only. Production refresh, serving and Provider fidelity remain unverified.

## Judgment and Review handoff

Defined in [judgment.ts](../contracts/judgment.ts) and [review.ts](../contracts/review.ts). M4 discovers per Seed, proposes questions and records its Judgment, M7 Runtime alone completes the recorded Judgment, Lifecycle remains the sole Belief writer, M6 owns Review publication and delivery, and M8 durably records the accepted decision. A Review states what was grounded when its Judgment was recorded, and nothing later changes it. Runtime validates completeness before recording: the recorder it binds to each run accepts a Judgment only through `recordJudgment`, which applies `findJudgmentProblem` for the run's actor first. These application messages and trace payloads are never new cognitive atoms (C4, C9, C13, C16).

Covered can have zero outputs. If that decision rests on evidence, for example on an assertion that explains the difference, the result carries its own Basis and read links, both or neither. This shows why nothing was asked without creating a Belief. Results with outputs never repeat evidence at this level. Unresolved carries a reason and no outputs. Delivery `board` means feed-only: use it for a useful open question. Use `notify` for a consequential decision needing input. Lack of coverage alone cannot establish a defect. No standalone Work Unit, seed list, minWatermark or top-level outputs in the durable Judgment; reconstruct Seeds from validated Results. Actual freshness belongs in execution Trace. Each output has its own evidence binding: for an inference the draft's Basis and actual read links suffice. A Review uses its own Basis and actual read links, or derives the Basis from its targeted inferred output when identical. An existing-ref Review must have its own Basis.

One check covers every binding. The listed reads must have opened each cited revision. A whole-source citation needs a complete read of the whole source; a line citation needs one complete range read covering the cited lines. A whole-source read alone cannot establish that a line locator exists, so the recorder rejects line citations without a successful covering range read. A read that was cut supports no citation, so read the cited range again.

1. Allocate a stable operation ID independent of the attempt Run ID. Validate exact Seed coverage against the runtime Work Unit and every output/binding before recording. A Review target is an existing committed revision or an index of an Inferred output within the same SeedResult. An index must resolve to the indicated kind, never another Seed's output.
2. Durably record the Judgment before attempting a write. Flatten nested Inferred outputs to the ordered create mutations deterministically by result and output order, retaining the association to their SeedResult/output positions. Runtime submits them once through Lifecycle under the original actor, causes and operation ID. If none are needed, use the exact existing refs without an empty commit.
3. On success resolve each linked Inferred output to its corresponding `commit.changes[index].after`. Link the committed result to the recorded decision. On rejection publish nothing. On ambiguous completion look up the original operation first.
4. Runtime hands the publication to M6, which stores one Review per Review intent with the exact target, judgment TraceRef, question, reason and delivery, and shows it as an [Alert](#human-interaction). Deduplicate retries by operation ID and stable Review output position. Retrying notification reuses the Review. Independent discoveries may repeat questions; complex semantic matching and aggregation are deferred until actual need.
5. M7 resumes interrupted work from recorded intent and committed outcome. A crash after commit must not rerun inference. Repair only provable links, withhold publication if required evidence is missing, and expose incomplete runs. A trace failure cannot roll back a successful canonical write.

## Human interaction

**Status.** Approved design for M6 (T11), not implemented. What exists is the intake it submits to, the [Human Provider](#provider-contract) (M2). Reasons are in [product §8.3](product.md).

```text
Judgment → Review → Alert
                      ⇣ may be referenced, many to many
                Conversation → explicit confirmation → Human Provider → Asserted Belief → later investigation
```

M6 holds two logically independent capabilities in the same process, without a new service or a separate database.

| Capability | Owns | Leaves to others |
|---|---|---|
| Alerts | Publication of Reviews, the feed, local notification, each person's read state | Findings (M4), evidence traversal (M8) |
| Conversation | Turns, references, read-only answers, confirmation, the submission and its retry | Search and exact reads (M3, M1), interpretation and admission (M2), maintenance of existing Beliefs (Dream) |

- **Alert.** Shows one published Review: question, reason, exact target, the time its Judgment was recorded (not when it was delivered) and the evidence in Trace. Feed-only and notified Alerts share the feed; `notify` adds a local notification. An Alert cannot be answered, edited, closed or withdrawn. There is no hold window, validity scan or merging of similar Alerts. Marking it read changes only that person's view.
- **Ask.** Answers from the [Cognitive Interface](#cognitive-read-contract) and Trace with exact citations, and may use the Gateway. It works with the stable read operations alone and discovers optional capabilities at runtime. Its run acts as `agent`, which the role matrix gives no write. No admission, mutation, Review or investigation.
- **References.** A Conversation can reference any number of Alerts and exact Belief revisions, or none. M6 resolves each reference before it submits and refuses one that does not resolve.
- **Confirmation.** Until a person confirms, nothing leaves M6 for cognition: no Provider call, Source, Belief, commit or investigation. On confirmation M6 freezes **one** `HumanSignal` with the whole conversation so far: the question of each referenced Alert and other needed context as earlier turns, every turn in order with its speaker, and the person's own confirming words as the final turn. A Teach without an Alert takes the same path and can be a single turn. A person who continues and confirms again makes a new submission with its own capture.
- **Interpretation (M2, implemented).** The Human Provider captures one `text/plain` Source per submission: metadata lines (submission, author, Review and target if given, turn count), then each turn under a `Turn i of n, by kind/id` line, every line of the turn prefixed by `>`. Only `>` lines can be cited, so a turn cannot forge or cite metadata, and a turn's text is never parsed. Every Belief must cite the final turn (enforced in code). It records only what the final turn states or confirms. Opinions, disagreements, hypotheses and agent statements of earlier turns are context, never claims, however many speakers share them. A short final turn such as "Yes" must also cite the turn it answers, and the claim is written out in full; this is enforced by the prompt and checked by the [fixtures](../evals/ingestion/human-signals.json), not by code. A target is context only: never cited and never a source of missing words. Claims are concrete, scoped Asserted drafts admitted atomically: community defaults to public and enterprise defaults to restricted become two claims.

**Submission, retry and recovery.** M6 stores the exact signal under a new `submissionId` before it calls M2, so every retry sends identical content. It calls `HumanSignalIntake.submit(signal, context)` inside a run whose `taskId` is `human-<submissionId>` (the Human Provider's `taskIdOf`) and whose actor is the Human Provider, or `deliver(signal, { causes })`, which sets up that run itself. M6 keeps the last result beside the signal. That is all the state there is: a signal without a result is sent again.

- `admitted`: keep the returned Source and the commit's exact `changes[i].after` refs. The commit is an ordinary external change and is investigated like any other; there is no separate feedback trigger. The referenced Alerts stay as they are.
- `empty`: the final turn made no claim, for example because it was uncertain. Nothing was written. Say so. The person can continue the Conversation.
- `failed`: nothing is known to be admitted. Show the failure and offer a retry of the same signal when it is `retryable`. A failed interpretation is a visible error, never an uncertain answer.
- `rejected`: show it. The same submission ID with other content, including a changed earlier turn, is `idempotency_mismatch` once the first content was admitted. Before that M2 cannot detect the change, so M6 itself must never change a stored signal.

After a crash M6 sends the stored signal again. If it was admitted, M2 returns the same commit without a second write or model call (C5–C7, C9, C10, C13, C16).

### Contract gaps for T11

[review.ts](../contracts/review.ts) and `HumanSignal` still describe the retired workflow, in which a Review was answered, resolved or dismissed. Changing them is T11 work with owner review. Until then, use them as the second column says and build nothing new on the retired parts.

| Gap in the contract today | Use until the change | Recommended smallest change |
|---|---|---|
| `Review.state` and `Review.replies` (`ReviewState`, `ReviewReply`) make a Review a ticket. | Publish with `state: "open"` and `replies: []`, and never update them. | Remove both, so that a Review is immutable. |
| [Trace](../src/modules/trace/resolve.ts) uses `replies` for the exact link between feedback and a Review. | Name the operations that asked in the `causes` of the submission's run. A Belief then resolves to these operations and all their Reviews, but not to the exact one, and an Alert does not lead to its feedback. | Give Trace a lookup of M6's submissions, by operation ID and by referenced Alert, in place of `replies`. |
| `HumanSignal.reviewId` names one Review and requires `target`, its one Belief. Such an Answer cannot reference several Alerts or Beliefs, and the Human Provider still calls its final turn the "Final Resolution" in the capture and the prompt. | Send a Teach without `reviewId`. Its ordered turns can quote the ID and question of every Alert. But IDs in a turn are plain text that nobody checks, `target` still names one Belief, and `causes` are not part of the captured content, so a replay that changes only them is not rejected. | Replace `reviewId` and `target` by one list of references, Alert IDs and exact BeliefRefs, which may be empty. The Human Provider writes them into the metadata lines. They are then part of the immutable Source, and a replay with another list is rejected. |
| `HumanSignal.author` may be an `agent`, so an agent could confirm its own claims. | M6 submits only what a `human` author confirmed. | Accept only `human` as the author. Earlier turns keep any speaker. |
| `ReviewDelivery.board` is named after the retired Board. | Read it as feed-only. | Keep the value, because recorded Judgments hold it. |
| No contract describes read state. | — | None. Keep it private to M6: one row per person and Alert (C16). The person is the attributed participant, not an account. |
| No contract describes a Conversation or a submission before admission. | — | None beyond the Trace lookup above. Keep turns, references, and each confirmed signal with its last result private to M6 (C9, C13, C16). |

The last two rows add persistence to M6, so they need owner approval in T11 as well.

<a id="instrumentation-and-trace-approved-boundary-concrete-storageadapter-pending"></a>

## Instrumentation and Trace

Execution instrumentation is a horizontal shared capability, not a new cognitive role or a second knowledge system. Distinguish Belief provenance (basis DAG) from Run history (what actually happened). One user-visible trace must span multiple runs, batches, reads, commits and feedback; an Alert anchors an exact committed Belief and judgment trace.

**Why.** A later index rebuild can change which candidates a query returns even when the cited revisions survive. Saving only the winning references would lose what the reviewer needs to check for overlooked alternatives. Retaining bounded read snapshots costs storage and requires that the source material be appropriate for the shared demo Space.

- Shared Trace Recorder records append-only per-run events with run ID/sequence and call IDs (parallel calls may interleave): start, actual call input/output/failure, judgment, end. Instrument Runtime, cognitive reads, model gateway, Lifecycle and Review boundaries at execution time, not after the fact. Reuse actual immutable Commit refs (operation ID/watermark) rather than clone the domain record.
- Record each actual ReadResult snapshot including native context, projection checkpoint/readiness, capability/implementation version and query; return a trace ref to the caller alongside the result via instrumentation wrapper. Projection's own return schema remains unwrapped. Later replay reads the recorded result, never re-queries the current projection to fake history. Preserve actual bounded model inputs/outputs/config, exclude secrets. Record failures as well as success.
- Judgment records actual used Belief/Source/read-trace refs, short checkable rationale and missing information. Verify supplied refs, including Source ranges, were available in actual run context for that Seed/output; distinguish candidates from adopted premises. Never claim access to private model cognition. Trace refs and snapshots are operational data, not Beliefs or persistent semantic relation types.
- Preserve revision identity, exact historical reads and explicit missing/unavailable states. Publish Review only when necessary committed evidence and durable trace are present; trace write failure after canonical commit cannot undo the commit. Recover linked outcome via operation ID; surface incomplete traces without fabricated detail.

### Recorded output bindings

Defined in [trace.ts](../contracts/trace.ts). The event name stays an open string, so older readers survive newer events. JudgmentRecord is the Judgment with its operation ID, and it is recorded as one event.

Sequence is unique within an attempt. Correlate concurrent start/result events by call ID. Trace follows `causes` operation IDs across Runs and computes roots at query time. For M4, per-Seed Results and their ordered nested outputs hold all durable judgment data; the Runtime checks exact coverage before recording. Use individual output evidence bindings even for existing-ref questions with no mutations. For Dream maintenance record the submitted mutations, each with its own read links. A retrieved candidate alone does not count as adopted evidence. For retirement retain prior basis and recorded reason.

- `resolve(reviewId | BeliefRef | runId)` returns linked events, recorded snapshots and evidence in one traversal. Reverse lookup follows exact after-ref → commit operation ID + change index → producing judgment's original SeedResult and output binding (or Dream/Provider mutation) → actual calls. Join feedback through its captured submission; the exact link to an Alert is a [contract gap](#contract-gaps-for-t11). Follow exact refs, guard revisits and mark missing/unavailable branches. A causal operation with neither a run nor a commit is listed once in `unavailable`. A run alone, or a commit alone, proves that it happened. `findMissingLinks` derives what is absent between records that were found.
- `explain(BeliefRef)` deterministically displays the recorded claim, reason, cited revisions grouped by kind, original Source locators and recorded unknowns. Follow Basis recursively. No LLM or fresh search. UI can progressively disclose explanation, provenance and execution records from the same response. Do not retain failed-ingestion raw bytes in diagnostic traces.

Acceptance requires recorded replay, not identical LLM re-execution. Persist runs and ordered events in PostgreSQL with stable IDs and structured JSON payloads. Payload columns are `json`, not `jsonb`: a replay must return the recorded text exactly, `jsonb` rejects NUL and unpaired surrogates, and nothing queries inside a payload. Keep durable decision records recoverable by operation ID. `breakDownUsage` gives one line per model, operation and purpose, derived from the same recorded events as `usage`, so there is no second ledger. Each counter holds the known subtotal and the number of calls that did not report it. Unknown usage is counted and never shown as zero. The [trace suite](../tests/conformance/trace.ts) holds these checks and runs in memory and against PostgreSQL. Store exact references to immutable source bytes instead of copying them into events. Defer OpenTelemetry export. Operational spans cannot replace recorded replay.

**Visualization.** Expose an initial shared state and resumable SSE feed from existing commits and trace events. Use separate cursors for each stream, deduplicate by stable ID and refresh on gaps. Render Belief creation, adoption, retirement and Review links. This view of recorded runs is not the Timeline of [product §10.1](product.md), which waits until after the MVP. A retrieved candidate is not an adopted premise. Consumers need no access to private model reasoning or a dedicated visualization service.

**Verification (C9,C12,C16):** trace from an actual Alert through used reads, native snapshot and revisions to original source, newly changed projection does not alter old replay, failed call visible, missing/invalid reference rejected or shown unavailable, feedback bridges old and new runs, committed mutation reconciles with trace.

## Contracts before parallel work

Use the [M1–M8 acceptance map](modules.md) to pair each boundary with its producer, consumers, test doubles and integration evidence. Freeze executable contracts and shared fixtures before parallel implementation. The boundary map above describes capabilities inside those modules.

## Planned repository layout

Create directories only with meaningful files. `contracts/` owns executable schemas, types and public boundary contracts. [boundaries.test.ts](../tests/contract/boundaries.test.ts) enforces the import rules. `src/modules/` contains domain owners; public services and ports, no mandatory empty layers. `src/shared/` contains stable technical utilities/ports; `src/infrastructure/` adapters; `src/runtime/` scheduling plus thin Runner; `src/main.ts` composition root (split wiring by module if needed). `web/` consumes public contracts. `tests/` contract, integration and boundary tests; `evals/` fixed scenario fixtures. No duplicate editable domain schema, business behavior or scaffolding-only directory.

## Open implementation decisions

Bun with Drizzle transactions, both PostgreSQL extensions, the one-command build and CPU embedding loading work at the versions pinned in `package.json` and `compose.yaml`. The embedding process used 0.5–1.0 GB of memory, so size its host accordingly. Still run `bun run smoke:generation` against DeepSeek to confirm tools, structured responses and usage reporting. Verify checkpoint behavior with fault injection. Measure retrieval on mixed-language fixtures before tuning fusion, clustering cadence, batch windows, concurrency and budgets. Pin working versions and record results with the implementing change. Exact DDL, deployment credentials, rate sources, fixture owners and dates remain implementation work.
