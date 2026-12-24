# Architecture

## Target and implementation

**v0.6 target.** [Product](product.md), [Interaction](interaction.md) and [module acceptance](modules.md) specify intended behavior. The shared contracts, M1, M3 and M8 implement the Belief lifecycle of v0.6, and M4 classifies its results. M6 stores Tickets, discussions and resolutions and hands a resolution to the Human Provider. The [Skeptic](#skeptic-policy) of M4 can return dispositions, but Runtime does not ask for them yet, so nothing publishes a real Ticket. Implemented M1–M4 (Investigator), M7 and M8 support the demo with a recording desk, which still uses the earlier Review contract. Production of real Tickets, the scheduling of the Skeptic and M5 remain pending. The table says what is done and what a later issue has to change.

| Boundary | Keep | Change and migration test |
|---|---|---|
| M1, M3, M8 | Exact history, Basis, optimistic guards, atomic commits | Done. Open and Held read as Active, and Retired is terminal. Every old @revision still resolves, also from old judgments. No Revise. A correction creates a new ID and retires the old one, with a link to its replacement. See [upgrade](#upgrade-from-version-05). |
| M2 | Listener, Collector, Interpreter and grounded admissions | Built-in switches only. One authorized snapshot per merged main PR with stable upstream identity across overlapping polls. Versioned documents default to ordinary. Explicit guidance can trigger maintenance after admission. No inferred repeal from omissions. Done, up to the handoff to Dream: see [built-in sources](#built-in-sources). |
| M4, M7 | One result per Seed, recorded decisions, replayable effects | Done: an evidenced assessment of a covered Seed without outputs, and one class per question. Pending: bound investigation by period and Seed, and check candidates before public delivery. |
| M6 | Existing operation, result and output identity | Done: publication, personal read state, discussion, one resolution and its processing, in [interaction](../src/modules/interaction/index.ts). Pending: Topic Lifecycle, which owns persistent classifications. See [behavior and cases](interaction.md). |

No new infrastructure is required by these decisions. Plan migrations and backfill tests before changing stored event decoding.

### Upgrade from version 0.5

The application migrates its databases when it starts. Migration `0004` adds the nullable column `belief_revisions.replaced_by` and a check that every new revision is `active` or `retired`. It rewrites no row. An empty database gets the same schema.

**Why no backfill.** Recorded text is evidence, and the fingerprint of an old request covers its state word. So a row and a trace event keep what was written, and [legacy.ts](../contracts/legacy.ts) maps `open` and `held` to Active on every read. The original word stays visible in the column `belief_revisions.state` and in the raw `data` of the events that `resolve` returns. Nothing new is accepted through these mappings.

- **What stays.** Every old revision, commit, Source byte, judgment and recorded read resolves as before, also a second or third revision that a Revise wrote. A retry of an old operation gets its original commit, and a changed payload is still a mismatch. A task that was interrupted after its judgment was recorded finishes that judgment once, without a model call, and a Belief that it still has to create is Active.
- **Memory.** An index from before the upgrade keeps serving. A rebuild or a new Memory database holds the same heads.
- **Steps.** (1) Stop every process of the old version. (2) Copy the Core database. With no open connection, `create database beliefloop_v05 template beliefloop` in `psql`, connected to another database, is enough. A copy on the same server does not protect against losing the server. (3) Start the new version and wait for `/readyz`. A second start applies nothing.
- **An older application on an upgraded database.** It starts and reads, and can still retire a Belief. PostgreSQL refuses every Create and Revise from it, because they write `held` or `open`. Such a write fails as a defect and leaves nothing behind. Do not run both versions against one database.
- **Recovery.** There is no down migration. Stop the application, drop the upgraded Core database, rename the copy to its name, and drop the Memory database, which the application creates and fills again. What was written after the copy is lost.

[Tests](../tests/integration/legacy-upgrade.test.ts) hold these points on [rows that version 0.5 wrote](../tests/fixtures/legacy-v05.json). The steps, the recovery and the older application were tried by hand on that database.

**Known gaps.** The check is `NOT VALID`, so do not run `VALIDATE CONSTRAINT`: old rows would fail it. An old question has no classification and cannot become a Ticket. An old retirement has no link to a replacement, and none is guessed.

Earlier executable baseline (the interaction path changes above supersede this diagram):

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
| Skeptic (M4) | Scoped investigation and pending candidates | Grounded questions or final dispositions |
| Dream | Sampled Active IDs, guidance and retired dependencies | Evidence-preserving maintenance |
| Distiller (optional) | Scoped Cognitive Interface reads | Rebuildable [Briefs](#distiller) for inspection and optional context |
| Instrumentation | Actual calls, inputs, results and judgments | Immutable linked Run traces and recorded read snapshots |
| [Interaction](#human-interaction) (M6) | Checked finding and attributed discussion | Frozen Ticket and one resolution snapshot, topic catalog and user views |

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

**Delivery order.** Establish contract compatibility, exercise discovery, stable publication, resolution and actual reuse, then verify maintenance and recovery against [module acceptance](modules.md).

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
| [review.ts](../contracts/review.ts) | HumanSignal, Review, publication; partly [transitional](#contract-gaps-after-t11) |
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
| Ticket and Tag lifecycle | interaction / Ticket desk, Topic Lifecycle | M7 hands off checked proposals. M2 admits resolutions. M8 reads recorded links. |
| Model Gateway, tool execution utilities, clock, ID, logging | shared technical ports and adapters | any role needing the same capability |

Expose narrow functions/services via a public `index.ts` or equivalent. Modules do not import each other's domain internals, SQL tables or adapter implementations. The composition root binds dependencies and concrete adapters; domain code is independent of Bun, database drivers, HTTP and AI vendor SDKs. Use direct calls for synchronous collaboration and the durable commit/dispatch records for asynchronous work. Reuse identical business behavior through its owner; use `shared/` only for stable cross-cutting utilities/ports, not as an ownerless business-services folder. Separate role implementations may compose the same capabilities differently. Do not merge coincidentally similar logic with different intent.

### Persistence boundary

Define stores around domain needs (e.g. BeliefStore, DispatchStore, TraceStore, ReviewStore) rather than a universal CRUD or SQL abstraction. Lifecycle owns the validation and atomic commit boundary: new revisions, head updates, operation dedupe, single Space watermark and ordered outbox commit together, even if implemented behind several internal ports. State-dependent checks belong inside the transaction or an equivalent correct concurrency control boundary. Adapters may use database-specific SQL/migrations; do not force lowest-common-denominator search on memory projections. New source snapshots and their draft creates participate in the same short admission transaction, coordinated by Lifecycle. Existing source references remain immutable.

Use PostgreSQL only, including integration tests. Store immutable Source bytes as BYTEA in the admission transaction. Serialize short writes on the single commit-counter row before checking operation identity and heads. This trades peak throughput for simple commit ordering. Keep external object storage deferred until it can meet the same rollback guarantee.

M1's stores are defined in [ports.ts](../src/modules/cognitive-core/ports.ts). One `commits` row per operation is both the ordered log entry and the deduplication record, so the two cannot disagree. `UnitOfWork.write` takes the counter lock before it runs any caller code, and it rejects when a store call failed, even if the caller caught the error.

Run every transaction through `Database.transaction`, never through Drizzle's own. **Why.** Drizzle uses Bun's `begin()`. In Bun 1.3.11 it can hang forever after the pool loses its connections, and it reports success when PostgreSQL rolled back after a caught error. `openDatabase` also never sends more queries at once than the pool has connections, because Bun then puts several statements on one connection, where a query can hang forever or lose columns. A transaction runs its statements one at a time for the same reason. Revisit this when Bun fixes all three.

A query or transaction fails as `unavailable` 30 seconds (`CALL_LIMIT_MS`) after the call, including the wait for a free connection. A call that is still waiting then sends nothing. A call without an answer may have written, and a new pool replaces the one it used. A new pool also replaces one that lost a connection, at once; calls that already run on the old one have 5 seconds to finish. **Why.** Once a connection was lost during a call and is back, a pool of Bun 1.3.11 sends two calls down it at once, and one of them hangs or gets the rows of the other. A network that goes silent never reports a lost connection. PostgreSQL gets the same limit as `transaction_timeout`, which needs version 17 or newer, so an abandoned transaction does not keep the counter lock. A lease on work that calls the database must last longer than the limit or be fenced. Migrations have no limit.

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

Defined in [belief.ts](../contracts/cognition/belief.ts) and [source.ts](../contracts/cognition/source.ts).

- **State** is Active or Retired. It says whether the system still uses a claim, and nothing about how sure it is: that belongs to `confidence`, `scope` and the reason of the Basis. The content of a Belief never changes. Its only later revision is its retirement, with a reason and optionally `replaced_by`, the exact Belief that took its place. A Belief from before version 0.6 can have more revisions.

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
| CD-05 | Correct a Belief by a new one and retire the old; the exact old ref resolves to the unchanged old record |
| CD-06 | Source cannot mutate in place; same upstream location can have successive snapshots with retained provenance |
| CD-07 | Reject cyclic premises; recursively recover actual evidence |
| CD-08 | Swap storage adapter/rebuild projection without changing canonical references |
| CD-09 | Feedback forms a concrete assertion; does not change a prior Observed record or convert its kind |
| CD-10 | Reject fabricated Source/Belief references and invalid locators from any caller; resolve admitted evidence through Trace |

<a id="mutation-contract-approved-executable-contract-pending"></a>

## Mutation Contract

Defined in [mutation.ts](../contracts/mutation.ts). The sole public write boundary is `LifecycleManager.commit(batch, context)`. The trusted execution context binds the actor, and the Lifecycle Manager owns validation, state changes, IDs, transactional ordering and persistence. `ActorRef` comprises a kind and ID: Provider, Investigator, Dream, Skeptic, Distiller or human/external attribution. Human/external input writes only through Provider.

**Why.** A retry after a lost response asks whether the same write succeeded. A revision conflict means another writer changed the claim under consideration. Automatically retrying against the new head could erase a scoped exception that the original author never saw. Report the conflict and follow the role policy. Dream skips until later maintenance; a genuinely new decision receives a new operation ID.

- Create and Retire are the only mutations. Retire names the exact revision that its author saw and appends one that keeps the prior claim, scope and basis and records the reason. One operation per existing identity per batch. A draft cannot set retired directly, and a retired Belief never becomes active again. Semantic merge in this POC applies only to Inferred under Dream. No temporary intra-batch premise references; basis refers to already committed revisions.
- **Correction.** A Create and a Retire in one batch, so that both happen or neither. `replacement` on the Retire names the new Belief: by its position in the batch (`mutationIndex`), or by its exact reference if it already exists, as after a new version of a document. Lifecycle stores the resolved link as `replaced_by`. A replacement must exist and be Active. If its head moved, the batch is a conflict like any other target. An Inferred Belief cannot replace an Observed or Asserted one. The link is optional, because a claim can end without a successor.

| Trusted actor kind | Create | Retire |
|---|---|---|
| Provider | Observed, Asserted | None |
| Investigator | Inferred | None |
| Dream | Inferred | Existing Observed, Asserted or Inferred when supported |
| Skeptic | Inferred, each paired with a feed-only Review in the same durable judgment | None |
| Distiller | None | None |
| Human/external | Through Provider | None |

`findForbiddenWrite` holds this matrix, and Lifecycle applies it to every batch together with exact refs. The trusted application boundary also checks Skeptic's paired intent and adopted evidence. `Forbidden` denotes a role-disallowed action, without a user-level visibility branch. Observed/Asserted may coexist when semantically equivalent; new evidence or a changed declaration creates a new identity, and only Dream can retire the superseded claim.

- **Source admission (M2 → M1, C1/C13).** Only trusted Provider calls can attach prepared captures. M2 maps one nonempty PreparedIngestion to one batch with its sources and an ordered create per draft. A valid zero-draft result bypasses commit. Validate SourceRefs against stored snapshots or this batch's prepared captures. Reject duplicate snapshot IDs, invalid locators, unreferenced captures and non-create Provider mutations. Persist bytes and metadata inside the same Unit of Work as revisions. Include source identity, metadata and byte digest in request equality. Recover a committed operation before checking whether its snapshot ID already exists.
- Atomic transaction: validate exact refs, basis and stable kind, compare expected heads, write immutable revisions, advance heads, record operation idempotency, increment a transactional Space watermark and append the Commit Log/outbox. A sequence allocated before commit is not sufficient for commit order. Return ordered before/after refs matching operations. No LLM or remote I/O held in the write transaction. Validate exact premise revisions exist, not that they are still current; expected-head checks apply only to mutation targets. An inference based on a historical revision can be committed and later reconsidered. No read-set/latest-premise rejection or synchronous dependency cascade.
- **Order of checks.** The schema and the trusted actor answer first. Then, under the counter lock, Lifecycle looks the operation up before it judges anything else: the role matrix, captures, targets, conflicts and basis follow. **Why.** A late retry must get its original commit although its target moved on or its snapshot ID exists by now, and a changed payload must be a mismatch whatever else is wrong with it.
- **Failures.** A commit that the store could not answer returns Unavailable, also when the connection was lost at the commit itself. Any other failure of the store is a defect and rejects. A rejection is never an uncertain write, so a caller cannot retry a defect as if it were an outage.
- Discriminated success with Commit or typed Invalid, Forbidden, Conflict (current head), IdempotencyMismatch, Unavailable. Same operation ID and identical committed request returns the original result; different payload fails. Retry uncertainty with the same operation ID; on target conflict report it to the role; Dream skips until later maintenance; never force automatic semantic retries. Never silently rebase a semantic change. No hard delete or semantic arbitration.
- Transaction adapter/Unit of Work obtains a connection, binds transaction-local repositories, commits or rolls back, and releases resources. This is a narrow persistence boundary, not an ORM change tracker or a new domain module.

**Verification (C5,C13):** atomic rollback on any failed op, also in the last step of a correction, expected-revision race, immutable old refs, duplicate retry and mismatched payload, monotonic concurrent commit order, invalid premise/kind and forbidden role-write rejection, retired-only reason, immutable Observed/Asserted semantics, Inferred-only merge, PostgreSQL integration with competing connections.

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

`waitFor` waits only for the projections that search queries. A disclosed projection, such as cluster membership, is reported as it was and never waited for. A projection counts as caught up when it is not `not_ready` and its checkpoint has the watermark. A read never waits: its answer carries the checkpoint it used, and says when the Commit Log has commits after it. **Sync beside the wait.** Only `serve` syncs in the background. So the monitor that the application gives to Runtime also synchronizes the projection while an investigation waits: at once, and again every `projectionSyncMs` until the wait ends. `drain`, `investigate` and any other caller get this without a step of their own. The process runs one sync at a time, shared with the timer of `serve`. The wait keeps its meaning and its limit. A sync that is slow or fails is logged, holds nobody up and shows in the recorded progress. One that is still running when the wait ends goes on, later reads use what it brings, and `close` stops it. The first sync of a process also loads the local embedding model, which took 4 to 6 seconds on a busy 4-core machine. The default wait of 15 seconds leaves room for that. It ends as soon as the index is there, so only an index that stays behind costs all of it, in every attempt.

The [tests](../tests/integration/memory-freshness.test.ts) cover core 102 with clusters at 90 for a unit at 100, core 99 after the wait, an unavailable projection and progress that moves between two recorded reads.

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
2. Batch eligible Seeds by count or time. Meter each independent investigation start, including each Seed inside a batch.
3. Persist dispatch with target service, its existing typed input/reference, causal events, remaining budget, stable identity, state and retry progress. A Work Unit contains its own minWatermark; the private dispatch payload can retain inputs for recovery without a separate Work Unit entity.
4. When eligible, respect concurrency and the bounded freshness wait and invoke a module service through Runner; wait for actual completion, not mere request acceptance.
5. Record result; committed mutations independently enter projection sync and later scheduling. Do not route cognitive payloads from one module's return value to the next.

| Signal | Investigation | Maintenance |
|---|---|---|
| Newly active Belief of any kind | Eligible, including internal inference | Guidance document admission also queues a focused check |
| Periodic tick | Sample Active Seeds without external input | Random selection without replacement |
| Retirement | Recheck pending candidates that used this premise | Queue direct dependent inferences |
| Candidate window expires | Skeptic checks latest evidence | No recursive review |

Runtime owns scheduling state outside cognition. Persist queue, deduplication keys and period consumption. Only the clock replenishes the configurable Seed allowance. Defer excess work fairly, retain hard per-attempt limits and separate accounting by model. No lineage depth or cycle identifier on a Belief. Test idle queues, concurrent claims, restart and fan-out. A rate cap alone cannot prove semantic convergence.

**Current external-only dispatch below** describes the pre-migration implementation.

**Dispatch implementation.** [runtime.ts](../src/runtime/runtime.ts) runs in the application process. There is no queue server.

- *The commit feed is the queue of waiting seeds.* Each poll reads the feed after the stored cursor, so nothing is remembered between polls. A batch is flushed once 100 seeds wait or the oldest has waited 30 seconds, and it holds whole commits. One transaction moves the cursor and stores one `dispatches` row per unit of ten seeds. It does nothing if another process moved the cursor first. Only Provider commits give seeds. The cursor passes other commits, but never a seed that waits.
- *A task ID follows from its batch*, for example `investigate-42-1`, so a repeated flush cannot create a second task. The caller of a manual investigation chooses the ID, and the same ID continues the same task. For a task that Runtime stored, `investigate` takes a claim like a worker and accepts only the stored seeds.
- *A claim is a lease.* It lasts longer than the deadline of one attempt, so a healthy owner never loses it and renews nothing. Every later write names the claim. An owner that wakes up too late cannot change the task, start a model call that costs, or record a judgment.
- *Runtime alone completes a Judgment.* The Investigator investigates its seeds and records one Judgment, and its work ends there. Every attempt looks for a recorded judgment, asks the Investigator only if there is none, and then [completes what is recorded](../src/runtime/finish-judgment.ts): one commit through Lifecycle under the original actor, causes and operation ID, if the judgment creates anything, and then publication through the Review Desk. A rejected commit publishes nothing. A crash after the commit is made up for by the next attempt without another inference, and both effects go by the operation ID, so neither repeats. An attempt without a recorded judgment fails.
- *Budget and identity come from Trace.* Each run records its invocation at its start. A retry gets the original actor and causes and what all earlier runs left of the original allowance, which is never more than the original. So the run with the largest recorded allowance holds the original invocation, whatever clock stamped it or however its ID sorts. Only the Runner records the start of a run, as its first event; the trace a role gets refuses another one. Model calls and tokens of all runs are subtracted from it. A changed configuration gives a retry nothing new except the deadline. Whether a call costs follows from the model that it recorded, not from the profiles of today. There is no second ledger. This assumes that concurrent first attempts at one task ID use the same inputs and budget settings: two manual `investigate` processes that start the same unmanaged ID on an empty history with different limits leave the larger one as the original. The POC accepts this and adds no coordination.
- *A model call is admitted before it is sent.* The Trace record of its start is written in one short transaction under a lock on the task. The transaction checks that the attempt still holds the task and counts such starts in all its runs against the same original allowance as a retry. At its limit it refuses the call, so of two attempts that see the last call left, only one spends it. The judgment is recorded under the same lock and check. No transaction stays open during the call.
- *Retries end visibly.* An attempt has a deadline of three minutes. A retryable failure is tried three times, with delays of one, two and four minutes. After that, one closing pass may finish a recorded judgment. It is recovery only: it never asks the Investigator, so it is not a fourth inference attempt. Otherwise the task ends as `failed`, and its row and Trace give the reason. Nothing retries a failed task by itself: an operator runs `investigate` with its ID and seeds to finish a recorded judgment, and a new ID starts a new one.
- *Some stops are not failures of the task.* A shutdown gives the claim back without using up an attempt. So does `misconfigured`, for example a wrong or rejected model key. It also stops this process from claiming until it is restarted, because every other task would fail in the same way. Evidence still comes in and waits as pending tasks. The `dispatch_halted` log names the failure category, its fixed reason, the profile, provider and model, and the action: correct the startup configuration and restart. It never holds a key or a provider answer. Nothing probes or reloads the configuration. Rate limits, timeouts and unavailable providers take the normal retry path.
- *Without a Review Desk nothing is consumed.* Nobody could receive a question then. The application says so at the start, and evidence waits in the feed.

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

[composition.ts](../src/composition.ts) is that root. The server, the CLI, the tests and `bun run simulate:dispatch` all use it. It starts nothing by itself. `compose(config, options)` takes `config.databaseUrl` (Core) and `config.memoryDatabaseUrl` (Memory) and opens one pool for each, closed together on shutdown. Core must migrate or nothing starts. The Memory database is prepared at the start too, but if that fails the application starts without it, logs `memory_unavailable`, and every projection tick tries again. Core cognition never depends on Memory: commits, exact reads, Trace and dispatch keep working, and search reports the projection as `not_ready`. `/readyz` answers 200 only when both are ready, and its body says which is not: `core` (reachable) and `memory` (reachable, `vector` and `pg_trgm` installed, migrated). `bindServices` adds what another module still owes: the Review Desk of M6. The Investigator is M4's, bound to M3's reads and to the generation profile of the `investigator` role, and the projection monitor is M3's with a sync beside it, unless a test binds others.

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

**Verification (C13,C14).** Exercise count and time triggers, deferred work, internal fan-out, restart, mixed projection watermarks and an exhausted budget with work remaining.

<a id="provider-contract-approved-executable-contract-pending"></a>

## Provider Contract

Defined in [ingestion.ts](../contracts/ingestion.ts). `prepare` also takes the ExecutionContext, because a model-based Provider needs its budget, trace and cancellation. Provider owns the trigger and the entire source-to-draft interpretation, including its prompt/Harness. Listener, collection and interpretation are logical steps, not mandatory separate interfaces or services.

- Capture approved shared source bytes/version/coverage and prepare zero-to-many atomic drafts in memory. Existing structured input can use deterministic code; unstructured input can use a single schema-constrained LLM call (POC default) or provider-local Agent Harness. Validate the whole output, including real references/coverage. Failed, refused or truncated extraction is not an empty success. A legitimate zero-draft result is a no-op with no orphan source.
- Invoke the existing Lifecycle atomic admission boundary: one short database transaction persists new source bytes/metadata, draft creates, heads, idempotency, and ordered commit; any failure rolls back all. Drafts and unadmitted captures get no staging table. [Built-in sources](#built-in-sources) keep only what they need to continue and to show their history: the known pull requests, the uploaded text and the state of each. No object-store compensation or DB transaction spanning a model call. One signal is an independent atomic unit; other signals can prepare concurrently under bounded backpressure. Provider creates Observed/Asserted only, never mutates or semantically searches Belief Space; semantic duplicates and supersession are downstream work. Changed upstream evidence creates a new immutable snapshot.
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

### Built-in sources

[sources](../src/modules/sources/index.ts) surrounds the Text and Pull Request Providers with collection, configuration and history. Its [ports](../src/modules/sources/ports.ts) are a store, a small GitHub reader and the Providers. `serve` polls it every 5 seconds, `bun run start sources` offers every function by hand, and each merged pull request or document version is one independent delivery.

- *What is collected.* Pull requests merged into `main`, each with the whole diff of its merged head revision, once per repository and number. Nothing else: no open or closed ones, no other branch, no relevance filter, no webhook. `supported()` says so, and gives the document formats and limits. Merged says nothing about deployment.
- *Switch and access.* `enabled` is what a person chose. `access` is what GitHub last answered: unknown, authorized, denied or not found, with the time. Disabling stops the listing and holds pull requests whose diff was not read yet. Admitted evidence stays. Enabling again also collects what was merged meanwhile. The token comes from `GITHUB_TOKEN` alone.
- *Sync and backfill.* A repository starts with what is merged after it was added. A backfill, to a date or to the beginning, asks for more. Both read the listing by last update, newest first. A sync reads back to one hour before the end of the last one and records its progress only when it got there. A backfill stores its page and continues after a restart. A known number is never recorded twice.
- *Deliveries.* A claim with a lease of two minutes, renewed while the work runs, gives each delivery to one process. The operation ID is stored before the Provider is asked, so after a crash the next attempt finds the commit without GitHub or a model. Retryable failures get three attempts, then wait for a person. A rate limit or lost access pauses the whole repository and costs no attempt. A missing model key stops deliveries in this process until it is restarted.
- *Omissions.* The coverage of a Source names files that the diff lacks, binary content, and images and links of a Markdown document that were not opened. A diff that GitHub refuses for its size fails visibly.
- *Documents.* The name identifies a document. Markdown and plain text in UTF-8, up to 256 KiB. Its versions are immutable and numbered. The content of the newest version again is no new version, and going back to older content is one. Evidence locators are line numbers of the version's own text; a heading is no locator. The text and the outcome stay when nothing was admitted. `cognitionOf` gives the Beliefs of one version and the Tickets that cite exactly these, which M6 looks up.
- *Guidance.* A setting of the document, off by default. `pendingMaintenance()` offers every admitted version of a document that is guidance at that moment, with its Beliefs, until `acknowledge()`. Turning the setting on offers earlier versions too. Turning it off withdraws what nobody acknowledged and undoes nothing. Pull requests, ordinary documents and resolutions never appear there.

Accepted limits: a renamed repository counts as another one, and a database outage longer than the lease can cost a second model call but no second commit.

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
- Report limits as limits. A failed search, incomplete coverage or a used-up budget supports “I did not find X in this investigation”, never “X does not exist”. A negative claim needs evidence that establishes absence within a stated scope, such as a source that was read completely. The limits belong in the Judgment and Trace. They are no new Belief.
- Ask on positive evidence. A question rests on records that show a relevant relationship or a concrete ambiguity, and says what is unresolved. A missed search alone creates no Ticket proposal. A verified dependency whose adaptation could not be confirmed may justify asking about it. The text never says that the adaptation is missing.
- Stop when the Seed is sufficiently grounded or its budget is exhausted.

The Harness names no optional tool, parameter schema, call order, channel weight or private `native_context` field. It must work when only the stable operations exist. No source quotas, automatic source exclusions or changes to M3 ranking.

1. **Plan.** After the [freshness check](#projection-sync-and-freshness), perform a bounded initial search per seed. Use one planning call to propose complementary queries about the concrete change, underlying intent and possible dependencies or exceptions. Query hypotheses cannot serve as evidence. Ignore and trace unrequested keys. Fall back to the seed query for a missing plan.
2. **Retrieve.** Use the [Cognitive Read Contract](#cognitive-read-contract) and any optional capabilities the Agent chooses from those discovered at runtime. Interleave query results so one noisy query cannot consume the pool. Downrank near repetitions without merging distinct scopes. Share text once per exact BeliefRef and retain every contributing read, seed mapping and limitation. Compress by selection first. Inspect revisions and Sources when needed. Keep conflicting evidence visible.
3. **Compare.** Give the judge the observations and bounded evidence pool. For each seed request the applicable scope, comparison, exact references, uncertainties and short rationale. Other observations in the batch do not automatically become premises. Validate cited revisions and Source ranges against actual reads for that seed. Explicitly inspect and bind any newly adopted cross-seed premise. Reject contradictions between comparison and proposed action. A difference may be intentional. Insufficient evidence cannot establish agreement.
4. **Check coverage.** Runtime validates the candidate Judgment before durable recording: exactly one Result per requested exact Seed revision, no missing, extra or duplicate input, no invalid targets or evidence bindings, and for a Skeptic its own rules below. A bounded Harness repair may fill missing/invalid entries; when exhausted, explicitly account for each unresolved Seed with reason and no outputs. Covered-with-no-finding is valid, with or without adopted evidence.
5. **Publish.** Each SeedResult owns its own outputs, with individual adopted evidence/read bindings. Assemble one [Judgment](#judgment-and-review-handoff) per unit and record it only after validation. Investigator can create Inferred and propose Reviews; it cannot retire any existing Belief. Independent Seeds can discover the same inference. Preserve actual discovery history, allow temporarily duplicate beliefs and let Dream consolidate Inferred later.

**Limits of one unit.** They are the same for a unit with one Seed and for a group, and `DEFAULT_SETTINGS` in [composition.ts](../src/composition.ts) sets them. Each can be overridden.

| Limit | Default | Meaning |
|---|---|---|
| Tokens | 60,000 | Soft and cumulative over all attempts of the task. The last call may pass it. See [usage accounting](#model-gateway-and-usage-contract). |
| Model calls | 10 | Hard, over all attempts, with the plan, the answer and the repair. |
| Time of one attempt | 180 s | Hard. It includes the wait below. A retry gets a new deadline, but only the tokens and calls that are left. |
| Wait for the projection | 15 s | At most, once per attempt. It spends no tokens and no model calls of the unit. The run then goes on with whatever index there is and records its checkpoint. |

Exploration may start another round only in the first 90 s after the wait. So after a full wait at least 75 s are left for a round that already runs, the final answer and its repair.

**Provisional tuning.** These limits are starting values. Reserve room for a final answer. Bound tool responses and stop on exhausted budget or stalled discovery. No separate fixed tool-call count. The first values (5,000 for one seed, 15,000 for several, seven calls) ended exploration before its first round in every evaluated run, and 150,000 tokens found no more questions than 60,000. Revisit these values against incomplete coverage, missed questions and actual cost on representative inputs. See also [known limits](#investigator-known-limits).

**Implementation.** [investigation](../src/modules/investigation/index.ts) exports `createInvestigator({ read, gateway })`. A run holds all its state in one session and drops it at the end.

- *Rounds.* Code opens each Seed, asks `listCapabilities()` and searches once per Seed in the Seed's own words. One planning call proposes questions and queries, and code runs those queries. Then the model explores: each further call returns either tool calls or the answer. Exploration ends when the model answers, after two rounds in a row that opened nothing new, or when another round would not leave room for the final answer: two calls (the answer and one repair), the tokens that the answer usually costs, half of the attempt's time and a bounded context. The final answer then comes from a fresh context without tools that holds everything opened so far, each record once.
- *Keys.* Code names what the model may refer to: `S1` a Seed, `B1` another Belief, `D1` a source and `F1` a fragment that was read. The model selects keys. Code resolves them to exact BeliefRefs, SourceRefs and the TraceRefs of the reads, and sets the kind, the state, output positions and the operation ID. An inference is Active, with its uncertainty in the confidence and the scope. The answer format has no field for a retirement. Keys mean nothing after the run, so in recorded text code replaces a key that the same statement cites with the claim or the source location. It leaves a key that the statement does not cite, and a word that a record itself uses, such as a storage service "S3".
- *Tools.* The model gets `search`, `get` and `read_source`, plus every capability of this run with its own description and input schema. The input sits under `input`, beside `seeds`, which says for which Seeds the call is. Characters that vendors refuse in a tool name become `_`. A capability whose name then collides, is too long, or whose schema is over 8,000 characters is withheld and named in the trace. Where a schema expects a BeliefRef, a key is accepted and resolved, whatever the capability. A capability that fails, takes over 20 seconds, is `not_ready` or has disappeared is reported to the model and in the limitations.
- *Evidence.* Code opens the best new hits of every search with exact `get` reads, and the others stay names: five after a search or capability that the model called, and two to five per Seed after its own two searches, fewer the more Seeds share the unit. The record is then opened, but that is neither a decision of the model to inspect it nor its adoption. A Belief or fragment supports a statement about a Seed only if a read for that Seed opened it. A source is cited through a fragment that was read in full: one over 4,000 bytes is read again up to its last whole line. A question about a new inference shares its evidence. If the comparison cites more, such as the rule that the Seed departs from, the question gets a basis of its own with both, and the inference keeps only what supports its claim.
- *Decision.* Per Seed the model states one comparison: `consistent`, `explained`, `different`, `nothing_comparable` or `insufficient`. Code derives the status and rejects contradictions, such as a question about something explained, agreement without other evidence, or an inference or a question only because no record was found. A relationship or a concrete ambiguity that the cited records show may justify a focused question, also when the evidence is `insufficient` to decide. Code checks the comparison and the citations. Whether the cited records really show it, and whether a sentence claims more than they do, is the model's judgment. `nothing_comparable` becomes unresolved if no search could answer in the run.
- *Repair.* One call sees only the Seeds without a valid result, their evidence and the problems. The valid results stay as they are. What a rejected result cited without a read for its Seed is opened for it first. A Seed that is still invalid, a refusal and a used-up budget give explicit unresolved results. An outage, a deadline or a cancellation rejects, so that Runtime retries. An attempt that starts with no call or token left records every Seed as unresolved without a call.
- *Trace.* Beside the recorded reads and model calls there are three harness decisions. `investigation.plan`: the Seeds with their keys, the tools offered and withheld, accepted plans, ignored keys, Seeds that fell back to their own words, and why a plan is missing. `investigation.retrieve`, once per retrieval step: who asked (`initial`, `plan`, `agent`, `repair`), the round, the tool, the Seeds and the input, then hits, opened keys, reads and problems. `investigation.outcome`: why the run ended, the limit that ended exploration, repairs and what is left of the allowance, and per Seed the comparison, the rationale, the limitations and the use of each piece of evidence (`adopted`, `omitted` or `not_opened`, with a reason where the model gave one). No private reasoning is asked for or stored.

**Evidence stages.** The trace of a run tells for each Seed how far a record got. Keys hold within one run, and `investigation.outcome` maps each to its exact reference. A step counts for the Seeds in its `seeds`.

| Stage | Where it stands |
|---|---|
| Retrieved | The exact reference is in the `hits` of an `investigation.retrieve`. `origin: "agent"` says that the model asked for this search or capability. With any other origin, code did. |
| Opened by the agent's request | The key is in `opened` of a step with `origin: "agent"` and the tool `get` or `read_source`. |
| Opened automatically | The key is in `opened` of any other step: the searches of code, the repair, and the best hits after a search or capability of the model. A capability that the model calls with a key does not open the record of that key. |
| Visible to the model | The record stands in the recorded input of a later model call, with long fields cut. A hit that was not opened shows its key only. |
| Adopted | `use: "adopted"` in the outcome, taken from the evidence and the Review targets of the recorded result. |

`opened` also lists what an earlier step had already opened, so the earliest step that names a key is the one that opened it. Code opens the Seeds before the first step. Whether a record influenced the decision is in no trace: that takes a counterfactual run.

`bun run investigate:demo` runs one small invented scenario with the real Providers, model and embeddings, and the recording double of the Review Desk. **Measured on invented cases** with the default profile: with their input included, a plan for one Seed cost 900 to 1,500 tokens and a final answer 3,300 to 9,200. Each exploration round cost 5,000 to 8,000 tokens, about 2,000 of them for the descriptions of all four optional capabilities.

<a id="investigator-known-limits"></a>

**Known limits.** Accepted for the POC. Measured with the default profile on invented cases, see the [diagnosis](https://github.com/GareArc/beliefloop/pull/54#issuecomment-7933607670).

- *An indirect relationship through an unstated fact was missed.* None of 12 runs found the "amber card" chain. That is one chain in two scenarios, not 12 kinds of relationship. The records never say that the colour of a card opens a door. With that one sentence added, 7 of 8 runs of a unit with four Seeds found the whole chain.
- *A larger unit can run out of tokens first.* With the same sentence, none of 4 runs of a unit with six Seeds found it, and all four stopped at the token limit. The two units differ in more than their budget per Seed, so this does not isolate the cause. A matched experiment, small units against a budget that grows with the Seeds, is deferred. So is research on projections.
- *Several Seeds can lead to similar Reviews.* Nothing merges them by meaning.

**Why.** The [tracer bullets](../evals/tracer-bullets.md) found indirect evidence beyond the first search, repeated context and invented task IDs. Sharing retrieval saves input at the cost of possible evidence leakage across decisions. Per-seed validation makes that trade-off testable. Independent runs can still propose semantic duplicates for Dream. Writes remain idempotent without requiring latest-premise checks.

### Dream (best-effort)
Runtime supplies bounded Seeds to Dream. During one sweep select a random subset from remaining Active identities. Store coverage in scheduler state. A bitmap or shuffled set is an implementation choice. Count completed Seeds once, including successful abstention. Skip retired ones, retry interrupted work, avoid counting incidental reads. A bounded cohort can admit newcomers on the next sweep. Reset after coverage. Keep periodic service available even under targeted load.

A guidance upload targets the new document’s admitted IDs. A retirement targets direct dependents. Neither limits what Dream can inspect. Ordinary PRs, documents and resolutions do not schedule dedicated maintenance on admission. Manual targeting is deferred. Preserve unmodified claims under uncertainty. Only propagate if a dependent actually retires. Local corrections create new identities. Consolidate only scoped equivalent Inferred claims with all evidence intact. Never rewrite human assertions, erase history or retire by age alone.

<a id="optional-skeptic-policy"></a>

### Skeptic policy

Skeptic is the primary conflict investigator. Investigator can still raise findings. Reuse M4 evidence validation and trusted actor wiring. Current Skeptic guards restrict output to board questions with two independent Observed or Asserted premises and paired inferences. A rule that they create only Open Beliefs went away with that state: what it protected is that each of these inferences has its question, and that is still checked. Review delivery changes explicitly with the contract owner. A final disposition can approve an existing notification without generating a new question. Never feed a disposition back into proposal generation.

**Dispositions.** `Disposition` in [ticket.ts](../contracts/ticket.ts) records approval, suppression or a recheck against the original candidate, as the event `disposition.recorded` in the run of the review. The judgment stays as it was. The recorder accepts it only from a Skeptic and only for a recorded question. An approval must have opened again everything that the candidate rests on, and must have searched with an answer. `recheck` means that the check was incomplete, and it publishes nothing. The recorder does not look for two dispositions of one candidate, and an approval says nothing about a premise that is retired after its reads: both belong to publication.

**Implementation.** One harness serves three roles. A `Role` in [prompts.ts](../src/modules/investigation/prompts.ts) says who acts, what it is told and what it is asked for. Session, evidence ledger, tools, retrieval, pacing and repair are those of the [Investigator](#investigator), whose words and behavior did not change.

- *Conflict investigation.* `createSkeptic({ read, gateway })` is an `Investigator` for a run whose actor is a Skeptic. Any other actor is refused before the first read. The model also sees when each Belief was recorded, so that it can tell an old observation from a conflict. Code sets the delivery to `board`, adds the Belief in question to the evidence, and sends back an output without two distinct Observed or Asserted premises or an inference without its question.
- *Final review.* `createCandidateReviewer({ read, gateway })` first does what needs no judgment. It opens again the premises, the source fragments and the target of the candidate, each with its current head, and what older conclusions among them rest on. Then it searches in the words of the question, by subject and aspect, and with the queries of a plan that looks for a later change, an exception, an intended difference or an answer. After that the model may explore with the tools and gives one verdict.
- *Decided by code, without a verdict.* A retired premise or target suppresses: the evidence of the candidate is frozen, so no later check could publish it, and what replaced the record is investigated as evidence of its own. Evidence that cannot be read again in full, a search that was not answered, a used-up budget, a refusal and an answer that is still unusable after one repair give `recheck`. An outage or a deadline rejects and records nothing.

| Verdict of the model | Decision | What code requires |
|---|---|---|
| `stands` | approve | A link that current records show: a departure from a rule, a contradiction or a dependency with a record for each side, or one record with two readings. A missing explanation is none |
| `explained` | suppress | A current Observed or Asserted Belief or a source fragment that explains the case |
| `outdated` | suppress | The same, and it is not part of the candidate's own evidence |
| `unsupported`, `not_actionable` | suppress | The records that show it |
| `incomplete` | recheck | – |

Whether a link or an explanation really covers the case is the judgment of the model. An approval adopts all evidence of the candidate and beyond it only current records, because publication refuses a retired one. The basis or reason holds the short rationale and what could not be established. `investigation.review` in the trace names the candidate, its judgment, the proposer where a commit names one, the reviewer, the verdict, the link, how the check ended and what became of each record. The answer has no field for a new question, and a review records no judgment, so there is nothing that could be reviewed in turn.

**Known limits.** An index that lags behind the Commit Log still answers. The model is told, but code does not block an approval, so Runtime should wait for the projection before a review. Two candidates about the same conflict can both be approved, because a review sees no other candidate or Ticket. [evals/skeptic](../evals/skeptic/README.md) compares publication with and without the Skeptic on development cases.

## Distiller

An optional reader alongside Investigator and Dream. Start manually on a bounded snapshot. Group records by similarity, sample representative and varied members, and use the Model Gateway to produce a short topic, claims with exact Belief revision references, and limits. Allow abstention. The grouping and model can change independently of consumers. No extra scheduler, durable queue or generic head framework is required.

Keep the latest result as a disposable derived view in existing storage. A read operation may return Briefs within a token budget. Each Brief must be scoped to its inputs. Drop unsupported references and withhold a Brief if its cited revisions become stale. Record the snapshot, model usage and actual sampled references for inspection. Humans can follow citations to Sources and correct via Teach. Distiller cannot mutate Beliefs, create Reviews or trigger another investigation.

Start with manual Distiller refresh. The only optional background for Provider interpretation is a Brief. Never inject projection tools or Cognitive Read into Provider. Brief use is opt-in for experiments. Missing or unavailable Briefs leave ingestion unchanged. Background can guide attention but cannot substantiate a draft. The [pilot](../evals/tracer-bullets.md#distiller-pilot) tested a snapshot and downstream judgments only. Production refresh, serving and Provider fidelity remain unverified.

## Judgment and Review handoff

**Current recorded handoff.** Steps below describe the existing desk seam. In the target, step 4 stages private candidates. Public delivery follows the separate stability check.

Defined in [judgment.ts](../contracts/judgment.ts) and [review.ts](../contracts/review.ts). M4 discovers per Seed, proposes questions and records its Judgment, M7 Runtime alone completes the recorded Judgment, Lifecycle remains the sole Belief writer, M6 owns Review publication and delivery, and M8 durably records the accepted decision. A Review states what was grounded when its Judgment was recorded, and nothing later changes it. Runtime validates completeness before recording: the recorder it binds to each run accepts a Judgment only through `recordJudgment`, which applies `findJudgmentProblem` for the run's actor first. These application messages and trace payloads are never new cognitive atoms (C4, C9, C13, C16).

Covered can have zero outputs. If that decision rests on evidence, for example on an assertion that explains the difference, the result carries its own Basis and read links, both or neither. This shows why nothing was asked without creating a Belief. Results with outputs never repeat evidence at this level. Unresolved carries a reason and no outputs.

**Assessment.** A covered result without outputs can say `aligned`: the Seed was compared with a recorded rule and complies. The Basis then has to adopt both sides of that comparison, each opened by a read of the result: the exact revision of the Seed, and another Belief that is Asserted and was the Active head when the run read it. M4 adds the Seed itself if the model did not cite it. M4 sets it if the model calls the records consistent, a search could answer, and the model names the cited record whose rule the Seed complies with. Code checks that this record is such an Asserted Belief. A Seed that only resembles another implementation gets no assessment, whatever is cited beside it, and a wrong or missing name costs nothing else. Without the assessment, "covered" says only that there was nothing to report, so never show it as compliance, and an unresolved Seed is an incomplete check. Asserted also covers statements that are no rule. Whether the named record really states one is the model's judgment, and `investigation.outcome` shows which record it named.

**Classification.** Each question has its own class, never the Seed: `difference` if the cited records themselves show two sides that differ, otherwise `open_question`. M4 derives it: a difference needs the comparison `different` and a record for each side in the evidence of that question. The recorder checks the two sides. It refuses a question without a class, because it could never be published.

Delivery `board` means feed-only: use it for a useful open question. Use `notify` for a consequential decision needing input. Lack of coverage alone cannot establish a defect. No standalone Work Unit, seed list, minWatermark or top-level outputs in the durable Judgment; reconstruct Seeds from validated Results. Actual freshness belongs in execution Trace. Each output has its own evidence binding: for an inference the draft's Basis and actual read links suffice. A Review uses its own Basis and actual read links, or derives the Basis from its targeted inferred output when identical. An existing-ref Review must have its own Basis.

One check covers every binding. The listed reads must have opened each cited revision. A whole-source citation needs a complete read of the whole source; a line citation needs one complete range read covering the cited lines. A whole-source read alone cannot establish that a line locator exists, so the recorder rejects line citations without a successful covering range read. A read that was cut supports no citation, so read the cited range again.

1. Allocate a stable operation ID independent of the attempt Run ID. Validate exact Seed coverage against the runtime Work Unit and every output/binding before recording. A Review target is an existing committed revision or an index of an Inferred output within the same SeedResult. An index must resolve to the indicated kind, never another Seed's output.
2. Durably record the Judgment before attempting a write. Flatten nested Inferred outputs to the ordered create mutations deterministically by result and output order, retaining the association to their SeedResult/output positions. Runtime submits them once through Lifecycle under the original actor, causes and operation ID. If none are needed, use the exact existing refs without an empty commit.
3. On success resolve each linked Inferred output to its corresponding `commit.changes[index].after`. Link the committed result to the recorded decision. On rejection publish nothing. On ambiguous completion look up the original operation first.
4. Runtime hands the publication to M6, which stores one Review per Review intent with the exact target, judgment TraceRef, question, reason and delivery, and shows it as an [Alert](#human-interaction). Deduplicate retries by operation ID and stable Review output position. Retrying notification reuses the Review. Independent discoveries may repeat questions; complex semantic matching and aggregation are deferred until actual need.
5. M7 resumes interrupted work from recorded intent and committed outcome. A crash after commit must not rerun inference. Repair only provable links, withhold publication if required evidence is missing, and expose incomplete runs. A trace failure cannot roll back a successful canonical write.

## Human interaction

M6 owns the product records described in [Finding, feedback and topic contracts](interaction.md). A read-only assistant has no write tools. There is no requirement for an independent conversation to resolve a Ticket.

### Contracts of the Ticket path

[ticket.ts](../contracts/ticket.ts) defines shapes and pure steps. [M6](#tickets-in-m6) stores Tickets and resolutions. The [consumer examples](../tests/contract/findings.ts) lead one finding through all of them.

- `Candidate` names a recorded question by operation and output position. It is private until publication, and it is also the retry key of its publication.
- `Ticket` is what publication freezes. `ticketContent` copies the question, the class, the exact evidence and the target from the judgment and its commit, and keeps the proposer apart from the approval. The publisher adds the ID, the Tag IDs and the time.
- `Resolution` freezes the resolver, the conclusion, the time and every turn once, each turn with its speaker, time, mentioned members and cited Beliefs. The turns are in order, and none is later than the resolution. Freeze the time after the last turn is fixed, or a concurrent comment makes the snapshot invalid. `ResolutionIntake` says apart from it how far the Human Provider got, so a failure never reopens a Ticket. `resolutionSignal` makes the one submission, whose ID follows from the Ticket. The submission carries speakers, texts and cited Beliefs, and the captured Source names each cited revision on the line above its turn, which cannot be quoted as evidence. Times and mentions stay in the snapshot. The interpreter sees the cited reference, not the claim behind it.

### Tickets in M6

[interaction](../src/modules/interaction/index.ts) is the public service, and [the composition root](#dependency-injection-and-resource-lifetime) exposes it as `Application.interaction`. There are no HTTP routes yet. The identity of a person comes from trusted wiring.

- *Publication.* `publish` locks the Belief Space row that every canonical write takes first, so no retirement can come between the check and the Ticket. It checks the premises of the candidate, its target and the premises of its approval. If one is no longer the Active head, it stores nothing and names it. A candidate that already has a Ticket gets that one back, whatever changed since.
- *Discussion and resolution.* Turns and the resolution of one Ticket take turns on its row. The service sets the time, never before the last turn. What comes after the resolution is refused. The same resolution submitted again gets the stored one, so a lost answer is no error. A comment has no such retry key: sent twice, it stands twice.
- *Processing.* The resolution and its pending handoff are stored in one transaction. `processResolutions` claims what is due and delivers it, one after another. `serve` calls it every `pollMs`. A retryable failure is tried `attempts` times in all, with a doubling delay. Any other failure, a rejection or the last attempt waits for `retry`, which sends the identical snapshot. A handoff whose process ends without a word gets one attempt more, to find a commit that is already there, and then waits for `retry` too. Every attempt has the whole budget of a Human Provider run.
- *Two processes.* A claim has a lease of one minute, and the process that works on it renews it. **Why.** A lease that covers the longest extraction would block the feedback for half an hour after a crash. If two attempts overlap all the same, they have one operation ID and therefore one commit. A crash after the admission is recovered from that commit without a model call.
- *Reads.* `list` serves the feed and the inbox, and `total` a badge. `citing` names the Tickets that are about given Beliefs or rest on them. `inspect` shows one Ticket with its discussion, its processing and each cited Belief: the exact revision that was cited, and beside it what the Belief is today.

### Contract gaps after T11

- `resolve` finds what a disposition is about. It does not yet lead from a Ticket or a resolution to its records.
- `Review` and `ReviewDesk` are the earlier contract, and Runtime still uses them. `reviewId` of a submission keeps its name and holds the Ticket ID.

- Keep the recorded Judgment and exact evidence per output. Preserve historical Review identities and Trace lookup. Never assume one Judgment equals one Ticket.
- Replace the desk’s immediate-publication assumption with a durable private handoff and separately idempotent publish. Do not hold an execution lease through the stabilization window.
- Offer bounded Topic search, detail and proposal by capability. Proposals are requests to Lifecycle. Keep Tag bindings out of canonical cognition. M6 serves reverse lookups through owner interfaces.
## Instrumentation and Trace

Execution instrumentation is a horizontal shared capability, not a new cognitive role or a second knowledge system. Distinguish Belief provenance (basis DAG) from Run history (what actually happened). One user-visible trace must span multiple runs, batches, reads, commits and feedback; an Alert anchors an exact committed Belief and judgment trace.

**Why.** A later index rebuild can change which candidates a query returns even when the cited revisions survive. Saving only the winning references would lose what the reviewer needs to check for overlooked alternatives. Retaining bounded read snapshots costs storage and requires that the source material be appropriate for the shared demo Space.

- Shared Trace Recorder records append-only per-run events with run ID/sequence and call IDs (parallel calls may interleave): start, actual call input/output/failure, judgment, end. Instrument Runtime, cognitive reads, model gateway, Lifecycle and Review boundaries at execution time, not after the fact. Reuse actual immutable Commit refs (operation ID/watermark) rather than clone the domain record.
- Record each actual ReadResult snapshot including native context, projection checkpoint/readiness, capability/implementation version and query; return a trace ref to the caller alongside the result via instrumentation wrapper. Projection's own return schema remains unwrapped. Later replay reads the recorded result, never re-queries the current projection to fake history. Preserve actual bounded model inputs/outputs/config, exclude secrets. Record failures as well as success.
- Judgment records actual used Belief/Source/read-trace refs, short checkable rationale and missing information. Verify supplied refs, including Source ranges, were available in actual run context for that Seed/output; distinguish candidates from adopted premises. Never claim access to private model cognition. Trace refs and snapshots are operational data, not Beliefs or persistent semantic relation types.
- Preserve revision identity, exact historical reads and explicit missing/unavailable states. Publish Review only when necessary committed evidence and durable trace are present; trace write failure after canonical commit cannot undo the commit. Recover linked outcome via operation ID; surface incomplete traces without fabricated detail.

### Recorded output bindings

Defined in [trace.ts](../contracts/trace.ts). The event name stays an open string, so older readers survive newer events. JudgmentRecord is the Judgment with its operation ID, and it is recorded as one event. Reading is more tolerant than writing: `JudgmentRecord`, `RecordedMaintenance` and `referencesIn` also accept what version 0.5 recorded, and `Judgment` and `Maintenance` do not. Content that cannot be read proves nothing when a revision is matched with the decision that wrote it.

Sequence is unique within an attempt. Correlate concurrent start/result events by call ID. Trace follows `causes` operation IDs across Runs and computes roots at query time. For M4, per-Seed Results and their ordered nested outputs hold all durable judgment data; the Runtime checks exact coverage before recording. Use individual output evidence bindings even for existing-ref questions with no mutations. For Dream maintenance record the submitted mutations, each with its own read links. A retrieved candidate alone does not count as adopted evidence. For retirement retain prior basis, recorded reason and replacement.

- `resolve(reviewId | BeliefRef | runId)` returns linked events, recorded snapshots and evidence in one traversal. Reverse lookup follows exact after-ref → commit operation ID + change index → producing judgment's original SeedResult and output binding (or Dream/Provider mutation) → actual calls. Join feedback through its captured submission; the exact link to an Alert is a [contract gap](#contract-gaps-after-t11). Follow exact refs, guard revisits and mark missing/unavailable branches. A causal operation with neither a run nor a commit is listed once in `unavailable`. A run alone, or a commit alone, proves that it happened. `findMissingLinks` derives what is absent between records that were found.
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
