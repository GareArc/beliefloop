# Architecture

**Status: POC product baseline v0.4; approved contract-first architecture baseline. Startup, migrations, readiness and the [shared contracts](../contracts/index.ts) are implemented. The domain modules are not.** The rationale and product acceptance are canonical in [product.md](product.md) §2–11; this file owns the engineering boundary map and agreed design before code lands. The files in `contracts/` define every shared shape and port. This file keeps their meaning and reasons, and does not repeat them. Product journey, rationale and C1–C16 stay in product.md; See [module responsibilities and acceptance](modules.md) for independently verifiable handoffs.

![Architecture](../assets/brand/architecture.svg)

## Boundary map

| Component | Receives / reads | Owns / produces |
|---|---|---|
| Provider (Listener, Collector, Interpreter) | Its own authorized external/init/feedback signals | Prepared immutable snapshots and zero or more grounded drafts; create-only atomic admission |
| SourceStore | Authorized bytes and metadata | Immutable captured bytes and stable Source refs |
| Lifecycle Manager / Belief Space | Mutation Batch, exact expected revisions | Canonical revisions, heads, ordered durable Commit Log and typed outcomes |
| Memory Projection | Ordered commits, rebuild snapshot | Rebuildable index and independent durable checkpoint |
| Cognitive Interface | Standard queries and optional native capabilities | Exact refs, explicit freshness and coverage; no cognition writes |
| Runtime | Committed external deltas, optional Provider dispatch, scheduled/manual cognitive triggers | Batch, persistent dispatch, concurrency, retry and freshness policy |
| Runner (inside Runtime) | Execution context and module operation | A single Run; cancellation, budget and execution instrumentation |
| Investigator | Changed seeds, Cognitive Interface | Bounded discovery and mutation proposals; review-worthy findings |
| Skeptic (optional M4 policy) | Small independent sample and related reads | Board questions only, through the same Judgment handoff |
| Dream | Bounded incrementally changed seeds and Cognitive Interface | Independent Deduplicator / Curator / Synthesizer strategies; best-effort maintenance |
| Distiller (optional) | Scoped Cognitive Interface reads | Rebuildable [Briefs](#distiller) for inspection and optional context |
| Instrumentation | Actual calls, inputs, results and judgments | Immutable linked Run traces and recorded read snapshots |
| Review / Workbench | Committed finding, exact revision, trace | One searchable Review Request, selective ask; feedback goes through its Provider |

Only Lifecycle writes canonical cognition; role modules use public ports, not another module's tables. New source bytes and their first Belief drafts become durable in the same admission transaction. Projections are derived; read candidates are not automatically premises. Review is a workflow, not a cognitive entity.

## Engineering architecture and stack

### Minimal ARD

**POC target, not implementation evidence.** One TypeScript/Bun modular monolith and one PostgreSQL database with pgvector. Serve the built React/Vite workbench from the app via Hono (HTTP and SSE). Start both with Compose, run migrations before readiness and keep individual module entry points on the same composition root. No separate broker, graph server, Python service or agent server. Use one demo workspace with configured identities and server-side scope checks, including on streams and source reads.

| Boundary | Implementation choice | Reason |
|---|---|---|
| Shared messages | Zod schemas in `contracts/`, derive TypeScript and model-facing JSON Schema | Validate untrusted input once per boundary without parallel editable types |
| Persistence | Drizzle ORM over Bun SQL, Drizzle Kit migrations | Typed repositories with explicit SQL for locking, vector search and ordered replay |
| Models | Vercel AI SDK Core behind M7, configurable DeepSeek adapter first | The role controls each step. No graph runtime or second orchestration layer |
| Verification | Bun tests, TypeScript typecheck, real PostgreSQL integration fixtures | Exercise the same transaction and extension semantics locally and in CI |

**Delivery order.** Start with user-supplied material through Text, replayable PR and Feedback Providers. No autonomous bootstrap crawler. Prove capture → search → judgment → Review → Answer → a different decision on a held-out change first. Then exercise maintenance, lag, recovery and provenance against [module acceptance](modules.md). This sequence leaves C1–C16 intact. Optional sampling, Brief injection and 3D rendering are outside the critical path.

### Executable contracts

Import everything from `contracts/`. Types, validation and model-facing JSON Schema all derive from the same Zod definitions.

| File | Defines |
|---|---|
| [primitives.ts](../contracts/primitives.ts), [failure.ts](../contracts/failure.ts) | IDs, text, time, hashes, watermarks, TraceRef, OperationError |
| [authorization.ts](../contracts/authorization.ts) | ActorRef, access labels, AuthorizationContext |
| [cognition/](../contracts/cognition/belief.ts) | Belief, BeliefDraft, Basis, [Source, SourceRef](../contracts/cognition/source.ts) |
| [mutation.ts](../contracts/mutation.ts) | Mutation, batch, Commit, result, write permissions, Lifecycle and commit feed ports |
| [read.ts](../contracts/read.ts) | Canonical and cognitive reads, projection results |
| [ingestion.ts](../contracts/ingestion.ts) | PreparedIngestion, Provider, admission result |
| [execution.ts](../contracts/execution.ts) | Invocation and execution context, budget, allowance, Runner |
| [model.ts](../contracts/model.ts) | Usage, model gateway and embedding ports |
| [judgment.ts](../contracts/judgment.ts) | Work unit, ReviewIntent, Judgment, evidence per output, seed coverage, Skeptic check, role ports |
| [review.ts](../contracts/review.ts) | HumanSignal, Review, publication |
| [trace.ts](../contracts/trace.ts) | Events, recorder, recorded judgment, resolution |

**Two kinds of check.** A schema decides what one message alone can show: shape, enum values, a nonempty basis, duplicate targets, an index inside its own judgment. The owning module decides what depends on stored state: whether a reference exists, whether the actor may read it, whether a target is still the head, whether an operation ID was used. Parse at each boundary, then let the owner check state. A JSON Schema cannot carry the cross-field rules, so always parse model output with the Zod schema as well.

**Outcomes.** A result that a caller must branch on is a return value with a `status`. Any other expected failure rejects with `OperationError`, whose code says whether a retry can help. A role reports a stale write as `conflict`. Runtime makes the conflict visible and applies the role's policy, which is described in the [Mutation Contract](#mutation-contract). It reports a lagging index as `behind`, and Runtime defers the task without counting an attempt.

**Authorization.** A Source carries the access labels it was captured under. A Belief needs the labels of every Source it rests on, directly or through premises. Each later revision also keeps the labels of the one it replaces, so swapping the evidence cannot open a restricted claim to more readers. A Review needs the labels of its target and of all evidence behind its question, because the question and its replies can reveal either. An answer is captured under its Review's labels, and a Teach about a Belief under that Belief's labels. An event needs the labels of the run that recorded it. Recovery follows the same rules: finding a commit, replaying it, finding a judgment or publishing again needs the labels of the stored result. Sharing a workspace is not enough. Trusted wiring builds the AuthorizationContext from a configured identity, never from a request or a model. This serves C1, C9 and CD-10. The commit feed is unfiltered and reports labels, so Runtime can split work by audience and projections can filter results.

**Doubles.** [tests/doubles/](../tests/doubles/cognitive-core.ts) holds simulated implementations of the ports that a module consumes: canonical core, cognitive read, model, embedding, execution context, trace recorder, review desk and reply intake. Their outputs are marked as simulated and are never product evidence. The [cognitive core suite](../tests/conformance/cognitive-core.ts) holds the stateful M1 checks. It runs against the double now, and must also pass against PostgreSQL. [publishing-defaults](../evals/publishing-defaults/README.md) holds the sanitized inputs for the shared proof.

### Module ownership and shared capabilities

Apply the [engineering principles](constitution.md#engineering-principles), not a mandatory class hierarchy. Contract shapes live outside implementations. Domain/application logic belongs to its owning module; callers use its public entry point or injected port. Separate role-specific reasoning strategies from reusable functionality.

| Capability | Owner / public boundary | Consumers |
|---|---|---|
| Canonical Belief mutation, history | belief / Lifecycle Manager, exact read | Providers, Investigator, Dream, review, memory |
| Raw source capture and lookup | source / SourceStore capability | Providers, cognitive reads, UI trace |
| Search, inspect, projection tools | memory / Cognitive Interface (canonical inspect delegates to belief, source read to source) | Investigator, Dream, authorized UI |
| Task admission, batching, scheduling | runtime / internal scheduling and direct service invocation | providers requesting reliable dispatch, investigation, maintenance |
| Execution trace capture and lookup | trace / shared recording and query capability | Investigator, Dream, runtime, review and UI |
| Review and feedback workflow | review / Review Request and feedback entry | Investigator, human/agent reviewers; feedback delegates to Provider |
| Model Gateway, tool execution utilities, clock, ID, logging | shared technical ports and adapters | any role needing the same capability |

Expose narrow functions/services via a public `index.ts` or equivalent. Modules do not import each other's domain internals, SQL tables or adapter implementations. The composition root binds dependencies and concrete adapters; domain code is independent of Bun, database drivers, HTTP and AI vendor SDKs. Use direct calls for synchronous collaboration and the durable commit/dispatch records for asynchronous work. Reuse identical business behavior through its owner; use `shared/` only for stable cross-cutting utilities/ports, not as an ownerless business-services folder. Separate role implementations may compose the same capabilities differently. Do not merge coincidentally similar logic with different intent.

### Persistence boundary

Define stores around domain needs (e.g. BeliefStore, DispatchStore, TraceStore, ReviewStore) rather than a universal CRUD or SQL abstraction. Lifecycle owns the validation and atomic commit boundary: new revisions, head updates, operation dedupe, workspace watermark and ordered outbox commit together, even if implemented behind several internal ports. State-dependent checks belong inside the transaction or an equivalent correct concurrency control boundary. Adapters may use database-specific SQL/migrations; do not force lowest-common-denominator search on memory projections. New source snapshots and their draft creates participate in the same short admission transaction, coordinated by Lifecycle. Existing source references remain immutable.

Use PostgreSQL only, including integration tests. Store immutable Source bytes as BYTEA in the admission transaction. Serialize short writes per workspace with a workspace row lock before checking operation identity and heads. This trades peak throughput for simple commit ordering. Keep external object storage deferred until it can meet the same rollback guarantee.

Each bounded context owns its repository ports. Share transaction binding, conditional writes, pagination and error translation in infrastructure. Bind repositories to the same transaction through the Unit of Work. No global mutable session. Only Lifecycle exposes Belief writes, even to another module using the same database. Drizzle definitions own physical schema only. Generate and review migrations from rebased main, serialize conflicting migrations and test an empty database in CI. Every process applies `drizzle/` under one advisory lock before it listens, because Drizzle itself does not serialize concurrent migrators. Never push ad hoc schema changes to a shared database.

<a id="cognitive-data-contract-agreed-design-executable-schema-pending"></a>

## Cognitive Data Contract

Defined in [belief.ts](../contracts/cognition/belief.ts) and [source.ts](../contracts/cognition/source.ts). Product semantics: [product.md](product.md) §2–5. This is not a storage schema.

- `Belief` is one complete immutable revision; identity and head are managed by Lifecycle. `BeliefDraft` is a derived input shape, not another domain entity. A draft cannot be retired: only a retire mutation can do that, and its reason is stored on the retired revision. Role outputs request mutations; only Lifecycle assigns committed ID/revision/time. State-transition and batch rules are in the Mutation Contract below.
- Four nonempty natural-language dimensions; unknown scope stated explicitly. Kind is fixed across an identity's revisions. Human confirmation of an inference produces a separate concrete assertion, retaining the original inference; new checked evidence alone can change Observed cognition. Correct a misclassified kind with a new identity and a traceable retirement, not a rewritten history.
- References are embedded value objects, not stored entities/relationships. `B-014@2` is the display shorthand for an exact BeliefRef; never resolve it to a moving head. SourceRef points to one immutable capture, optionally a verifiable position in those bytes (no fabricated precision). A position is a line range of a text capture, such as `L12-L18`. Cite any other media type whole. Source ID is the snapshot identity, not the upstream URL or content hash; new versions can yield new IDs; byte deduplication must preserve independent provenance. No bucket/path fields in the public Source shape. The raw captured bytes, including structured human feedback with identity, target, scope and response, are preserved separately.
- Basis must be nonempty in evidence (at least one real Source or exact premise), include a checkable reason, resolve authorized refs and ultimately trace to Sources without cycles. Observed and Asserted have direct Source evidence; Inferred may use Sources and/or Belief premises. Retrieval similarity and projection relations are not basis or stored cognitive relations. Syntax/shape is checked at boundaries from the same schema; semantic identity, exact-reference existence and lifecycle checks remain owner responsibilities, not an LLM validator.
- Neither role nor UI duplicates canonical schema, revision validation or source resolution. Generated artifacts must not become second editable sources.

### Initial cognitive contract tests

These refine existing C1/C2/C5/C9/C10/C11/C13 tests; they do not replace or weaken product acceptance. The schema tests and the cognitive core suite cover CD-01 to CD-06 and CD-10 against the double. All of them still need a real implementation.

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
| CD-10 | Unauthorized source access is rejected even through an authorized-looking Belief/Trace reference |

<a id="mutation-contract-approved-executable-contract-pending"></a>

## Mutation Contract

Defined in [mutation.ts](../contracts/mutation.ts). The sole public write boundary is `LifecycleManager.commit`. It takes the batch and the caller's AuthorizationContext, because a batch can only claim an actor and trusted wiring has to prove it. A producer may compose proposals, but the Lifecycle Manager owns validation, state changes, IDs, transactional ordering and persistence.

**Why.** A retry after a lost response asks whether the same write succeeded. A revision conflict means another writer changed the claim under consideration. Automatically retrying against the new head could erase a scoped exception that the original author never saw. We accept that a conflicting decision is dropped to preserve that distinction.

- Revise supplies a full next draft, with an exact expected revision; one operation per existing identity in each batch. Retire appends a revision preserving the prior claim/basis and records its retirement reason. Reinforce is Revise; keep needs no operation. No temporary intra-batch premise references; basis refers to already committed revisions.
- **Write permissions (C2, C13, C15).** `findForbiddenWrite` holds the table of what each role may submit, and Lifecycle applies it to every batch. Facts enter only with a Provider, because only a Provider captures Sources. Investigator, Skeptic and Dream can add nothing but inferences, and the others add nothing. `findRevisionProblem` guards the other way in, which is a revise that turns a checked fact into a new claim. A changed factual claim must cite a capture that the prior revision did not. Reading the same capture again is not new evidence. Dream keeps the wording of a fact, every scope and all earlier evidence. Code cannot tell whether a Source really supports a claim, or whether it is a person's statement or a file. The Harness and evals have to.
- **Merging facts (C15).** For equivalent Observed or Asserted Beliefs, revise one survivor with the combined evidence and retire the others in the same batch. A distinct abstraction is a new Inferred Belief, and the concrete facts stay. The survivor needs the labels of all the evidence it gains, so fewer people may see it. A retirement names no survivor, so code cannot check that the evidence moved.
- **Source admission (M2 → M1, C1/C13).** Only authenticated Provider calls can attach prepared captures. M2 maps one nonempty PreparedIngestion to one batch with its sources and an ordered create per draft. A valid zero-draft result bypasses commit. Validate SourceRefs against authorized stored snapshots or this batch's prepared captures. Reject duplicate snapshot IDs, unauthorized locators, unreferenced captures and non-create Provider mutations. Persist bytes and metadata inside the same Unit of Work as revisions. Include source identity, metadata and byte digest in request equality. Recover a committed operation before checking whether its snapshot ID already exists.
- Atomic transaction: validate authorized refs, basis and stable kind, compare expected heads, write immutable revisions, advance heads, record operation idempotency, increment a transactional per-workspace watermark and append the Commit Log/outbox. A sequence allocated before commit is not sufficient for commit order. Return ordered before/after refs matching operations. No LLM or remote I/O held in the write transaction. Validate exact premise revisions exist, not that they are still current; expected-head checks apply only to mutation targets. An inference based on a historical revision can be committed and later reconsidered. No read-set/latest-premise rejection or synchronous dependency cascade.
- Discriminated success with Commit or typed Invalid, Forbidden, Conflict (current head), IdempotencyMismatch, Unavailable. Same operation ID and identical committed request returns the original result; different payload fails. Recover an uncertain commit under its original operation ID. A target conflict writes nothing. Runtime reports it and applies the role's policy: Dream skips the target until later maintenance. No role is made to judge again. One that does makes a new decision under a new task ID. Never silently rebase a semantic change. No hard delete or semantic arbitration.
- Transaction adapter/Unit of Work obtains a connection, binds transaction-local repositories, commits or rolls back, and releases resources. This is a narrow persistence boundary, not an ORM change tracker or a new domain module.

**Verification (C5,C13):** atomic rollback on any failed op, expected-revision race, immutable old refs, duplicate retry and mismatched payload, monotonic concurrent commit order, invalid premise/kind rejection, retire/revise semantics, PostgreSQL integration with competing connections.

<a id="cognitive-read-contract-approved-executable-contract-pending"></a>

## Cognitive Read Contract

Defined in [read.ts](../contracts/read.ts). One logical `search`, `get` (exact canonical revision, formerly called inspect) and `readSource` for all consumers. Search supports natural language, optional scope/limit and explicit include_retired. Canonical get returns the requested revision and current head ref, never substitutes the head; source reads return authorized raw bytes or a bounded representation with coverage. Neither get nor source reads need a projection implementation.

Every read states the watermark it requires. Wiring decides whether M3 may answer from a bounded canonical fallback, which then appears as its own contribution. Otherwise the search returns `behind`.

Search-capable projections implement an internal search port; the composition root configures the default set. The Cognitive Interface queries that set in parallel within budget, deduplicates exact refs, and uses simple fixed quotas or rank fusion (not arithmetic on incomparable raw scores). The Agent sees one search tool, not N copies; optional native-only projections need not implement search. Preserve per-projection contributions, readiness, coverage, partial failures and original native results in Trace. POC can use one useful projection.

**Why.** The Agent should spend its context on reasoning, not choosing among identical tools. A graph path and vector score are different kinds of retrieval context, not calibrated cognitive truth. Expose genuinely different native abilities with `listCapabilities()` / `invoke(capability, input)`; validate descriptors and outputs using shared schemas, authorized exact refs and budgets. Similarity, paths and clusters guide exploration but are not evidence of a conflict; no mandatory contradiction-search algorithm. Record exact historical refs; no claim that every relevant belief was recalled.

### Projection sync and freshness

**Why.** Waiting for every index would let the slowest optional adapter stall unrelated investigations. Reading immediately could hide the very change that triggered the run. A required watermark protects that minimum while leaving callers responsible for disclosing incomplete coverage.

### Hybrid Memory Projection

One M3 adapter behind standard Search. Fuse lexical candidates (pg_trgm), exact cosine neighbors (pgvector) and reference neighbors (Graphology). Resolve embeddings through the [configured model profile](#model-profiles). Default to local CPU embeddings via Transformers.js, Xenova/multilingual-e5-small, quantized weights, 384 dimensions, mean pooling, normalization and the same `query: ` prefix for symmetric comparison. Persist a vector-space fingerprint covering backend, model revision, dimensions, pooling, normalization and preprocessing. Pin one profile for both indexing and query encoding. Reject incompatible vectors. On a fingerprint change, build a separate index, replay changes through the required watermark and switch query encoder and index together. Until ready use the prior compatible pair if permitted, otherwise report partial coverage or defer. A key rotation alone requires no rebuild. The pilot does not validate this Bun port or ranking parity.

- **Core.** Stage embeddings outside transactions. Persist index updates and progress, then publish readiness only once the graph has applied the same contiguous prefix. During partial application expose the last complete view or mark unavailable. Rebuild the in-memory graph before advertising readiness after restart.
- **Cluster.** Run Louvain periodically on a captured graph at W. Publish memberships and W together. Treat this as an optional capability with its own checkpoint in the existing result envelope. When included in a combined result, expose its W in `native_context` and disclose stale or missing coverage. Never report the core cursor as cluster progress.
- **Live reads.** A unit at 100 may see core 102 and cluster 90, then core 106 and cluster 104. Record both calls. A required core at 99 must defer or use the bounded fallback. No run-wide snapshot, no premise freshness retry and no promise that a later run will repair a miss. Evidence binds to the exact revisions adopted, even when results move between calls.
Consume Commit Log in watermark order; apply idempotently, advance continuous checkpoint only on success. Rebuild from a consistent canonical snapshot W plus replay after W. Never block all reads on optional projections. Runtime/reader bind required watermark and budget; the model cannot lower those constraints. If a required projection lags, defer or explicitly use a bounded canonical fallback. Optional lag is disclosed; absence is not proof; check actual heads and inspect exact refs. No claim of global snapshot or equal progress.

**Verification (C3,C11,C14):** exact historical reads, source authorization, truthful readiness/coverage, native context and ref validation, ordered retry/checkpoint and rebuild, different lag rates, required versus optional freshness, bounded search. POC one real useful projection plus a minimal second capability/lag test adapter, not several full frameworks.

<a id="runtime-and-runner-approved-executable-contracts-pending"></a>

## Runtime and Runner

Defined in [execution.ts](../contracts/execution.ts).

Runtime is a deterministic cognitive scheduler. Provider owns external trigger acquisition (PR webhook, doc listener, initialization, human feedback); the provider may request durable dispatch of its own work. Runtime never maps external event formats to providers. Providers can execute their own fast intake directly; reliable Runtime dispatch is optional, not a mandatory hop.

### Lifecycle and trigger policy

**Why.** A PR listener knows which upstream change matters and which revision to capture. Moving that choice into Runtime would require editing the scheduler for each new source. Scheduling investigation from committed changes gives all Providers a common starting point, at the cost of waiting for admission to finish.

1. Receive provider dispatch request, committed external delta, or internal manual/scheduled cognitive trigger.
2. Decide eligibility using deterministic policy (not semantic judgment); batch eligible committed external seeds by count OR time.
3. Persist dispatch with target service, its existing typed input/reference, causal events, budget, required watermark if applicable, stable identity, state and retry progress.
4. When eligible, respect concurrency/freshness and invoke a module service through Runner; wait for actual completion, not mere request acceptance.
5. Record result; committed mutations independently enter projection sync and later scheduling. Do not route cognitive payloads from one module's return value to the next.

| Signal / origin | Investigator | Dream |
|---|---|---|
| Provider commit (including concrete feedback and initialization) | Batch changed refs; feedback may seed original target | Eligible maintenance candidates |
| Investigator or Skeptic commit | No immediate automatic re-investigation | Eligible maintenance candidates |
| Dream commit | No automatic re-investigation | No immediate self-trigger |
| Scheduled or manual maintenance | No | Bounded work |
| Manual investigation | Explicit seeds | No |

All commits synchronize projections. Maintenance chooses bounded dirty/sampled candidates from prior progress, not all beliefs. For durable external investigation dispatch, commit consumption progress and admission preserve causal inputs and restart recovery. Dream is best-effort: a simple per-strategy in-memory cursor and bounded re-read after restart are acceptable; no separate durable Dream queue/checkpoint recovery protocol. Internal dispatch data is not a shared Task contract. Recover pending/interrupted activity with bounded retries and stable mutation operation IDs. At-least-once attempts, idempotent effects, not exactly-once execution. If a prior attempt already committed, recover its result instead of blindly recomputing under the same ID. Prefer a single final atomic batch per bounded cognitive run in POC.

**Dispatch implementation.** In one PostgreSQL transaction enqueue eligible external refs and advance consumption progress. Flush on count or elapsed time, then partition by work-unit size. Claim ready units in a short `FOR UPDATE SKIP LOCKED` transaction with expiring leases. Fence completion by claim identity. Release DB resources before invoking Runner. On expiry reclaim the same operation, consult its recorded judgment and commit before retrying, then resume any missing publication. Bound retries and surface exhaustion in Trace. No separate queue server.

### Runner and service calls

```ts
// Runtime / CLI / test calls the same application service:
await runner.run(invocation, context => investigator.investigate(unit, context))
```

**Why.** CLI, tests and scheduled work need the same cancellation and tracing behavior. Wrapping a typed call lets them share that behavior without maintaining a second payload schema for every service. The trade-off is that recovery must rebuild the call from durable inputs.

Invocation state contains stable task/dispatch ID, root/cause and causal event references, authorization and budget. The required watermark stays on the work unit, so the two cannot disagree. The task ID is also the operation ID of the task's one commit and judgment, so a retry finds both. The budget is what earlier attempts left over. Zero still allows recorded work to be finished. Runner adds unique run ID per attempt, run-bound tracing, cancellation/timeout signal; module-specific inputs remain on their own public service contracts. Root/cause links may cross tasks and batches; preserve multi-parent input links, not a fictitious single parent. Runner records start/outcome and cooperatively enforces budget/cancellation; Runtime owns retry/concurrency. It does not inspect service arguments, discover dependencies, route targets through a universal registry, or run the role's internal Agent loop. A callback is not durable data: Runtime reconstructs calls from its private dispatch records on recovery. Remote adapter calls can later use the same application port; network failures/cancellation require their own semantics.

### Dependency injection and resource lifetime

**Application-scoped Services + Execution-scoped State + Explicit Dependency Injection.** A composition root (handwritten TypeScript, akin to generated Go Wire wiring) creates adapters and service instances, then injects concrete dependencies via constructors or explicit factory functions. Logical module boundaries need not be separate services. Default one reusable, concurrency-safe instance per application process; a non-reentrant implementation may use an explicit factory. No mutable global run state, dependency reflection, Service Locator or generic DI container.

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

**Verification (C13,C14; module acceptance):** quantity OR time, no lost dispatch after restart, no self-trigger, concurrent runs with isolated state, bounded retries/cancellation, required checkpoint, real mutation idempotency, same service entry via CLI/test/Runtime, one independently runnable fixture per module, end-to-end causal trace. Concrete external dispatch queue, worker and CLI implementation remains ARD work; no exactly-once Dream execution requirement.

<a id="provider-contract-approved-executable-contract-pending"></a>

## Provider Contract

Defined in [ingestion.ts](../contracts/ingestion.ts). `prepare` also takes the ExecutionContext, because a model-based Provider needs its budget, trace and cancellation. Provider owns the trigger and the entire source-to-draft interpretation, including its prompt/Harness. Listener, collection and interpretation are logical steps, not mandatory separate interfaces or services.

- Capture authorized source bytes/version/coverage and prepare zero-to-many atomic drafts in memory. Existing structured input can use deterministic code; unstructured input can use a single schema-constrained LLM call (POC default) or provider-local Agent Harness. Validate the whole output, including real references/coverage. Failed, refused or truncated extraction is not an empty success. A legitimate zero-draft result is a no-op with no orphan source.
- Invoke the existing Lifecycle atomic admission boundary: one short database transaction persists new source bytes/metadata, draft creates, heads, idempotency, and ordered commit; any failure rolls back all. No durable staging/ingestion table, no object-store compensation or DB transaction spanning a model call. One signal is an independent atomic unit; other signals can prepare concurrently under bounded backpressure. Provider creates only, never mutates or semantically searches Belief Space; semantic duplicates and supersession are downstream work. Changed upstream evidence creates a new immutable snapshot.
- Retry transient failures finitely (POC default three attempts total, configurable). Preparation failures re-prepare; known commit rollback can retry already-prepared payload; uncertain commit uses the same operation ID and exact payload or queries the existing committed result, never invents another ID. Permanent failure/exhaustion logs and explicitly drops or leaves input available for redelivery; no partial data retained. Acknowledge/advance upstream only after successful admission or explicit drop. No exactly-once external consumption guarantee and no rollback of model/API costs. After a crash, recover a committed operation or recapture when the source is replayable; prepared memory is not durable.
- Use the [shared Model Gateway](#model-gateway-and-usage-contract) for model-based preparation. Prefer a direct structured call in the POC. Provider owns extraction semantics.

**Verification (C1,C2,C9,C13):** binary/text snapshots and 0/N drafts; reject malformed/refused/truncated results and invalid refs; simulated source/draft write failure leaves no partial source/Belief/commit; retry identical operation; independent parallel signals; bounded model calls.

## Model Gateway and Usage Contract

M7 wraps individual AI SDK calls. The role supplies instructions, schemas, allowed tools and the next-step decision. Validate model outputs before executing tools or submitting writes. Disable hidden SDK retries (`maxRetries: 0`). Count retries and repairs as physical calls. Before each call check deadline, rounds and remaining budget, estimate input and cap output with room for finalization. Stop if it cannot fit. Estimates cannot guarantee a hard billed-token ceiling. Preserve unknown usage when metering is missing.

### Model profiles

Model names in examples are defaults. Resolve named profiles once in the composition root and inject narrow generation or embedding capabilities. Keep two independent defaults (generation and embedding) and optional per-role generation overrides. No new registry, routing service or model fields on Belief. M3 owns vector compatibility. M7 owns clients, credential resolution, limits and usage. Roles own their Harness.

Example server configuration (illustrative, no credentials):

```yaml
profiles:
  standard: { adapter: deepseek, model: "<model-id>", keyEnv: DEEPSEEK_API_KEY }
  expert: { adapter: openai-compatible, baseUrl: "<approved-endpoint>", model: "<model-id>", keyEnv: EXPERT_API_KEY }
  local: { adapter: transformers, model: Xenova/multilingual-e5-small }
  remote: { adapter: openai-compatible, baseUrl: "<approved-endpoint>", model: "<embedding-id>", keyEnv: EMBEDDING_API_KEY }
generation: standard
embedding: local
roles:
  investigator: expert
```

- Activate only selected profiles. Omit the override to use the default. Switch embedding independently to a compatible local or authorized API backend. A new wire protocol needs an adapter. A model name alone does not imply API access.
- Validate active profiles before use. Check tool calling and structured outputs for Investigator, vector dimensions and finite values for embeddings. Fail the affected capability explicitly on unsupported settings. Never silently downgrade or send local content to a remote fallback.
- Bind the selected profile for the run. Resolve secrets only on the server. Never include keys in prompts, client config, logs or Trace. Use the provider-qualified model identity for accounting. Capture actual model revision when available. Record embedding usage as reported, without inventing missing counts.

### Metering

Defined in [model.ts](../contracts/model.ts) (M7 invocation, M8 recording, C9/C12). The shared Model Gateway owns adapters, structured output utilities, global concurrency, cancellation and timeouts. Each role owns its Harness. Transport retries draw from the caller's bounded allowance. A semantic repair is a new call within that same allowance.

- Attach the actual model and normalized usage to the existing [Trace](#recorded-output-bindings) call outcome, including rejected answers. Use null usage when totals are unavailable. Input includes cache hits and output includes reasoning. Total equals input plus output. Normalize provider counters once. Record counts only for reasoning, never private reasoning text.
- Derive one RunUsage per (runId, model) from distinct physical calls. Count each call ID once, including failed attempts, retries and any model-based compression. Replaying a recorded result adds no call. Missing breakdowns stay null. If a total is unknown, return null aggregate usage and expose the known subtotal and gap through Trace. Omit cost without reliable usage and pricing. Sum per-call estimates using the recorded rate version, time band and applicable categories. A shared call costs once even when many seeds or Reviews link to it. Per-seed averages are estimates.
- The Runner tracks one allowance per Run, shared only by calls within it. Reserve estimated input plus bounded output before concurrent calls, settle against reported totals and retain a conservative reservation for unknown usage. Include cached input. Stop if the next call cannot fit. A recovered dispatch accounts for prior attempts before granting remaining budget. This is cooperative admission control, not a billing guarantee.

<a id="investigator-and-dream-contracts-approved-executable-contracts-pending"></a>

## Investigator and Dream contracts

Both roles take a CognitiveWorkUnit and an ExecutionContext, and return one SeedOutcome per seed. See [judgment.ts](../contracts/judgment.ts). They call Cognitive Interface and Lifecycle directly. There is no generic executor contract and no result-routing layer.

### Investigator

Runtime partitions eligible changes by count per [product §8.2](product.md), with the same batch high watermark for each unit. Split incompatible authorization scopes before sharing context. Runner concurrency is independent of unit size. Reuse the Harness definition, allocate fresh messages, candidates, coverage and budget per Run. No conversation state crosses attempts.

**Default Harness (M4).** A work unit shares planning and judgment. Each seed retains its exact revision, discovery path and outcome.

1. **Plan.** After the [freshness check](#projection-sync-and-freshness), perform a bounded initial search per seed. Use one planning call to propose complementary queries about the concrete change, underlying intent and possible dependencies or exceptions. Query hypotheses cannot serve as evidence. Ignore and trace unrequested keys. Fall back to the seed query for a missing plan.
2. **Retrieve.** Use the [Cognitive Read Contract](#cognitive-read-contract). Interleave query results so one noisy query cannot consume the pool. Downrank near repetitions without merging distinct scopes. Share text once per exact BeliefRef and retain every contributing read, seed mapping and limitation. Compress by selection first. Inspect revisions and authorized Sources when needed. Keep conflicting evidence visible.
3. **Compare.** Give the judge the observations and bounded evidence pool. For each seed request the applicable scope, comparison, exact references, uncertainties and short rationale. Other observations in the batch do not automatically become premises. Validate cited revisions against authorized reads for that seed. Explicitly inspect and bind any newly adopted cross-seed premise. Reject contradictions between comparison and proposed action. A difference may be intentional. Insufficient evidence cannot establish agreement.
4. **Check coverage.** Key results by the requested seed refs. Reject unknown IDs and ambiguous duplicates. Keep valid results and retry only missing or invalid entries once if budget permits. Distinguish a reasoned no-finding from an unprocessed seed. Record the covered and unresolved seed refs on the Run outcome in Trace, with reasons for incomplete coverage. Never requeue indefinitely.
5. **Publish.** Bind each accepted result to its contributing seeds and reads. Assemble one [Judgment](#judgment-and-review-handoff) for the unit, using the existing Lifecycle and Review handoff. Do not publish from incomplete results. Scoped evidence may justify revision or retirement. Preserve historical facts and leave routine cleanup to Dream.

**Provisional tuning.** Start with 5,000 cumulative tokens for one seed or 15,000 for a multi-seed unit, up to seven model rounds including repair, subject to the invocation deadline and [usage accounting](#model-gateway-and-usage-contract). Reserve room for a final answer. Bound tool responses and stop on exhausted budget or stalled discovery. No separate fixed tool-call count. Revisit these starting values against incomplete coverage, missed questions and actual cost on representative inputs.

**Why.** The [tracer bullets](../evals/tracer-bullets.md) found indirect evidence beyond the first search, repeated context and invented task IDs. Sharing retrieval saves input at the cost of possible evidence leakage across decisions. Per-seed validation makes that trade-off testable. Independent runs can still propose semantic duplicates for Dream. Writes remain idempotent without requiring latest-premise checks.

### Dream (best-effort)

One module, independent replaceable strategies (prompts, agents or deterministic code):
| Strategy | Default timer | Goal |
|---|---:|---|
| Deduplicator | 2 min | Merge equivalent claim + scope and basis; retire redundant active items |
| Curator | 5 min | Check scoped supersession/obsolescence; revise/retire on evidence, preserve history |
| Synthesizer | 20 min | Create a useful independently checkable abstraction; preserve concrete distinct claims |

Each timer/manual call reads a limited increment of eligible changed refs from the existing Commit Log, deduplicates seed refs, quantity-splits using the same work unit/Runner, and uses normal Cognitive Read to find local candidates. Eligible seeds: external and M4 writes; Dream writes do not immediately trigger a new maintenance cycle and may be discovered via later local queries. No global scan, semantic task planner, per-runner offsets, separate maintenance records, durable Dream barrier or coordination service. Each strategy has one simple cursor (in-memory acceptable); no work means no LLM call, skip timer when same strategy already running. Independent strategies and units may run concurrently. Observe/log failures; on target revision conflict skip until later maintenance rather than automatic reinference. Best effort: a bounded recent re-read on restart and occasional skipped/duplicated maintenance are acceptable; no claim every change is processed. Explicit manual runs may select seeds. Keep exact revisions and retire reasons, no hard delete or blind age/low-confidence retirement. No automatic merge across scopes. POC config is editable, not a fixed business invariant.

**Convergence check (C13,C15):** stop external input; finite investigation work drains; Dream ticks without eligible changes no-op, no self-generated recursive investigation/maintenance chain; repeated inference is not independent evidence or reinforced confidence. Measure active count, redundant findings, actual calls and coverage, not a guarantee of semantic convergence. Historical recall is explicit. Test independent bounded runs, no entire-space scan, true duplicates preserved in ancestry, distinct scopes retained, held-out reuse and trace.

### Optional Skeptic policy

An independent M4 Harness can look for unresolved tension in quiet workspaces. Default off. When enabled, sample at most ten authorized active Observed or Asserted seeds every six hours via bounded indexed seeks. Skip overlapping ticks and empty samples. Reuse CognitiveWorkUnit, Runner, M3, Judgment and M6. Sampling is approximate and gives no coverage guarantee. A timer starts one bounded run. Disable independent ticks when testing drain. No internal output schedules another investigation.

**Enforce in code.** Bind the role from trusted wiring. Skeptic has its own actor kind, so Lifecycle itself limits it to creating open inferences. M4 calls `findSkepticProblem` before recording, because only the judgment shows which question belongs to which create. Both M4 roles may create only Inferred Beliefs. Investigator retains its existing revision proposal path through Lifecycle. It may keep an inference internal, ask for review or propose notification. Skeptic can abstain or request board review only. It may reference an existing authorized result or propose an open inference only when directly targeted by a board intent in the same durable judgment. For Skeptic, require two distinct authorized Observed or Asserted premises actually read for the tension. Reject unpaired creates, edits, retirements and notifications before submission. Before creating a new finding, check open questions by workspace, scope and sorted premise revisions. For existing results also match the target. This best-effort check can miss concurrent duplicates. Retry idempotency remains separate from semantic duplication.

**Leave semantics to the Harness.** Compare scope, time, intent and exceptions. A question can concern risk or ambiguity without a proven contradiction. No fourth kind, ticket taxonomy or model-assigned authority. Structural checks cannot certify a real conflict. Evaluate false alarms, misses and incomplete coverage separately.

## Distiller

An optional reader alongside Investigator and Dream. Start manually on a bounded snapshot. Group records by similarity, sample representative and varied members, and use the Model Gateway to produce a short topic, claims with exact Belief revision references, and limits. Allow abstention. The grouping and model can change independently of consumers. No extra scheduler, durable queue or generic head framework is required.

Keep the latest result as a disposable derived view in existing storage. A read operation may return authorized Briefs within a token budget. Each Brief must be scoped to its inputs. Drop unsupported references and withhold a Brief if its cited revisions become inaccessible or stale. Record the snapshot, model usage and actual sampled references for inspection. Humans can follow citations to Sources and correct via Teach. Distiller cannot mutate Beliefs, create Reviews or trigger another investigation.

Start with manual Distiller refresh. The only optional background for Provider interpretation is an authorized Brief. Never inject projection tools or Cognitive Read into Provider. Brief use is opt-in for experiments. Missing or unavailable Briefs leave ingestion unchanged. Background can guide attention but cannot substantiate a draft. The [pilot](../evals/tracer-bullets.md#distiller-pilot) tested a snapshot and downstream judgments only. Production refresh, serving and Provider fidelity remain unverified.

## Judgment and Review handoff

Defined in [judgment.ts](../contracts/judgment.ts) and [review.ts](../contracts/review.ts). M4 decides whether a finding warrants a question. M6 owns the searchable Review and its delivery. M8 records the decision. These are application messages and trace payloads, never new cognitive atoms (C4, C9, C13, C16).

No question means an empty reviews array. A bounded run can produce no mutations and no question. Use board for a useful unresolved issue and notify for a consequential decision needing a specific person's input. Notification points to the same record. Lack of coverage alone cannot establish a product defect.

1. Allocate a stable operation ID for the decision, independent of the attempt Run ID. Validate all targets before writing. A zero-based index refers only to this judgment's ordered mutations. A direct ref must be an authorized committed revision.
2. Durably record the judgment including ordered intents and output bindings described below before attempting a reviewed write. Submit mutations once through Lifecycle. If none are needed, use the exact existing ref and durable judgment without an empty commit.
3. On success resolve each indexed target to `commit.changes[index].after`. Link the committed result to the recorded decision. On rejection publish nothing. On ambiguous completion look up the original operation first.
4. M6 creates one Open Review per intent with the exact target, judgment TraceRef, question, reason, delivery and required labels. The publisher must be able to read the target and evidence of every question, or nothing is opened. Deduplicate by workspace, operation ID and stable review index. Retrying notify reuses the Review. This key does not collapse independent semantic discoveries.
5. M7 resumes interrupted work from recorded intent and committed outcome. A crash after commit must not rerun inference. Repair only provable links, withhold publication if required evidence is missing, and expose incomplete runs. A trace failure cannot roll back a successful canonical write.

## Human interaction

HumanSignal is defined in [review.ts](../contracts/review.ts).

- **Ask** reads authorized cognition through M3 and may use the Gateway. No admission, mutation, Review creation or investigation. Proactive Ask is a notification from an existing Review.
- **Teach** submits a claim to M2, optionally with an authorized target. **Answer** requires a Review ID and its exact target. M6 binds the authenticated author, checks access and target match and passes the original answer to the Human Provider. Keep the original scope and these anchors in the immutable structured Source. Use the submission ID scoped to workspace and Provider as the stable operation identity. Reject changed replay content.
- Admit concrete scoped Asserted drafts via normal atomic creation. Example: community defaults to public and enterprise defaults to restricted become two claims. Preserve observations. Link the Review to the resulting Source and exact refs, mark Answered, and let the ordinary external delta trigger investigation once. Include the original target as context when authorized. No separate feedback trigger.
- A crash between admission and Answered is recoverable by submission ID and committed Source. Reapply only the missing Review links/status idempotently. An explicit resolution can move Answered to Resolved independently of whether further inference occurs. Never reopen a closed Review on retry.
- An uncertain reply with no claim remains on the Open Review only. Dismiss changes workflow to Dismissed only. Neither produces a Source, mutation or investigation. Failed interpretation is a visible error, never an uncertain answer (C5–C7, C10, C16).

<a id="instrumentation-and-trace-approved-boundary-concrete-storageadapter-pending"></a>

## Instrumentation and Trace

Execution instrumentation is a horizontal shared capability, not a new cognitive role or a second knowledge system. Distinguish Belief provenance (basis DAG) from Run history (what actually happened). One user-visible trace must span multiple runs, batches, reads, commits and feedback; a ticket anchors an exact committed Belief and judgment trace.

**Why.** A later index rebuild can change which candidates a query returns even when the cited revisions survive. Saving only the winning references would lose what the reviewer needs to check for overlooked alternatives. Retaining bounded read snapshots costs storage and requires the same access controls as the underlying material.

- Shared Trace Recorder records append-only per-run events with run ID/sequence and call IDs (parallel calls may interleave): start, actual call input/output/failure, judgment, end. Instrument Runtime, cognitive reads, model gateway, Lifecycle and Review boundaries at execution time, not after the fact. Reuse actual immutable Commit refs (operation ID/watermark) rather than clone the domain record.
- Record each actual ReadResult snapshot including native context, projection checkpoint/readiness, capability/implementation version and query; return a trace ref to the caller alongside the result via instrumentation wrapper. Projection's own return schema remains unwrapped. Later replay reads the recorded result, never re-queries the current projection to fake history. Preserve actual bounded model inputs/outputs/config, exclude secrets. Record failures as well as success.
- Judgment records actual used Belief/Source/read-trace refs, short checkable rationale and missing information. Verify supplied refs were available in actual run context with permissions; distinguish candidates from adopted premises. Never claim access to private model cognition. Trace refs and snapshots are operational data, not Beliefs or persistent semantic relation types.
- Preserve source permissions on traversal, revision identity, exact historical read and unavailable/redaction states. Publish Review only when necessary committed evidence and durable trace are present; trace write failure after canonical commit cannot undo the commit. Recover linked outcome via operation ID; surface incomplete traces without fabricated detail.

### Recorded output bindings

Defined in [trace.ts](../contracts/trace.ts). [JudgmentRecord](../contracts/judgment.ts) keeps the mutations as well as the intents and bindings. Without them, an attempt that stops between recording and committing could not finish the decision it made. The first record for an operation wins, so two overlapping attempts cannot publish different decisions. The event name stays an open string, so older readers survive new events.

Sequence is unique within an attempt. Correlate concurrent start/result events by call ID in data. Links can span runs and multiple causal inputs. Keep one binding per mutation, including an empty read list for direct inputs, and one per question about an existing Belief. A question about one of its own mutations reuses that mutation's binding. Each binding lists the reads that returned its evidence. The exact adopted premises and SourceRefs live in the Basis of a create or revise, and in the binding otherwise. A retirement may rest on its reason alone, unless a question asks about it. A retrieved candidate alone does not count. The event's `links` list every read, including those behind a seed with no finding. `evidenceOf` resolves one question to its evidence from the record alone. For retirement retain the prior basis and the recorded retirement reason.

The recorded judgment also holds the requested work unit. Each requested seed revision must have exactly one outcome, and each output must belong to a seed, or the judgment cannot be recorded. `findSeedGaps` names what a model left out, repeated or made up. The role repairs those within its budget and records the rest as unresolved, with a reason and no outputs. Covered with no outputs is still a valid "no finding".

- `resolve(reviewId | BeliefRef | runId)` returns the authorized linked events, recorded snapshots and evidence in one traversal. Reverse lookup follows exact after-ref → commit operation ID + change index → producing judgment and its output binding → actual calls. Join answers to the originating Review through the captured submission. Follow exact references, guard revisits and mark missing or restricted branches without leaking protected content.
- `explain(BeliefRef)` deterministically displays the recorded claim, reason, cited revisions grouped by kind, original Source locators and recorded unknowns. Follow Basis recursively. No LLM or fresh search. UI can progressively disclose explanation, provenance and execution records from the same response. Do not retain failed-ingestion raw bytes in diagnostic traces.

Acceptance requires recorded replay, not identical LLM re-execution. Persist runs and ordered events in PostgreSQL with stable IDs and structured JSONB payloads. Keep durable decision records recoverable by operation ID. Store exact references to immutable source bytes instead of copying them into events. Defer OpenTelemetry export. Operational spans cannot replace recorded replay.

**Visualization.** Expose an authorized initial state and resumable SSE feed from existing commits and trace events. Use separate cursors for each stream, deduplicate by stable ID and refresh on gaps. Render Belief creation, adoption, retirement and Review links. A retrieved candidate is not an adopted premise. Consumers need no access to private model reasoning or a dedicated visualization service.

**Verification (C9,C12,C16):** trace from actual review through used reads, native snapshot and revisions to original source, newly changed projection does not alter old replay, failed call visible, unauthorized source withheld, feedback bridges old and new runs, committed mutation reconciles with trace.

## Contracts before parallel work

Use the [M1–M8 acceptance map](modules.md) to pair each boundary with its producer, consumers, test doubles and integration evidence. Freeze executable contracts and shared fixtures before parallel implementation. The boundary map above describes capabilities inside those modules.

## Planned repository layout

Create directories only with meaningful files. `contracts/` owns executable schemas, types and public boundary contracts. [boundaries.test.ts](../tests/contract/boundaries.test.ts) enforces the import rules below. `src/modules/` contains domain owners; public services and ports, no mandatory empty layers. `src/shared/` contains stable technical utilities/ports; `src/infrastructure/` adapters; `src/runtime/` scheduling plus thin Runner; `src/main.ts` composition root (split wiring by module if needed). `web/` consumes public contracts. `tests/` contract, integration and boundary tests; `evals/` fixed scenario fixtures. No duplicate editable domain schema, business behavior or scaffolding-only directory.

## Open implementation decisions

Bun with Drizzle transactions, both PostgreSQL extensions, the one-command build and CPU embedding loading work at the versions pinned in `package.json` and `compose.yaml`. The embedding process used 0.6–0.9 GB of memory, so size its host accordingly. Still smoke-test DeepSeek tools, structured responses and usage reporting. Verify migration order, lease recovery and checkpoint behavior with fault injection. Measure retrieval on mixed-language fixtures before tuning fusion, clustering cadence, batch windows, concurrency and budgets. Pin working versions and record results with the implementing change. Exact DDL, deployment credentials, rate sources, fixture owners and dates remain implementation work.
