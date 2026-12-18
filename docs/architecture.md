# Architecture

**Status: POC product baseline v0.4; approved contract-first architecture baseline. No implementation or executable contracts yet.** The rationale and product acceptance are canonical in [product.md](product.md) §2–11; this file owns the engineering boundary map and agreed design before code lands. Approved contract sketches below are the current engineering authority; replace them with links to executable definitions when implemented. Product journey, rationale and C1–C16 stay in product.md; detailed Provider and Review contracts are the next design work.

![Architecture](../assets/brand/architecture.svg)

## Boundary map

| Component | Receives / reads | Owns / produces |
|---|---|---|
| Provider (Listener, Collector, Interpreter) | Its own authorized external/init/feedback signals | Source snapshots via SourceStore; grounded drafts submitted through Lifecycle |
| SourceStore | Authorized bytes and metadata | Immutable captured bytes and stable Source refs |
| Lifecycle Manager / Belief Space | Mutation Batch, exact expected revisions | Canonical revisions, heads, ordered durable Commit Log and typed outcomes |
| Memory Projection | Ordered commits, rebuild snapshot | Rebuildable index and independent durable checkpoint |
| Cognitive Interface | Standard queries and optional native capabilities | Exact refs, explicit freshness and coverage; no cognition writes |
| Runtime | Provider dispatch requests, committed external deltas, internal scheduled/manual triggers | Batch, persistent dispatch, concurrency, retry and freshness policy |
| Runner (inside Runtime) | Execution context and module operation | A single Run; cancellation, budget and execution instrumentation |
| Investigator | Changed seeds, Cognitive Interface | Bounded discovery and mutation proposals; review-worthy findings |
| Dream | Bounded neighborhood, dirty/sampled candidates, Cognitive Interface | Consolidation proposals, concrete scope and protected history |
| Instrumentation | Actual calls, inputs, results and judgments | Immutable linked Run traces and recorded read snapshots |
| Review / Workbench | Committed finding, exact revision, trace | One searchable Review Request, selective ask; feedback goes through its Provider |

Only Lifecycle writes canonical cognition; role modules use public ports, not another module's tables. Raw bytes are durable before they are cited. Projections are derived; read candidates are not automatically premises. Review is a workflow, not a cognitive entity.

## Engineering architecture and stack

**Agreed:** TypeScript + Bun, pragmatic DDD, a modular monolith, contract-first development, replaceable persistence and SourceStore adapters. Use one deployable backend process with in-process capability calls and a composition root; the workbench can be served as static assets. Local/test SQLite must not constrain production persistence. Do not scaffold microservices, RPC, a plugin registry or a universal database framework.

**Recommended, not yet validated:** PostgreSQL as the first production-grade persistence adapter, Zod as the schema source (derive TypeScript types and JSON Schema from it), Bun SQL or a thin adapter over the necessary drivers, Hono, an AI SDK/model gateway, React + Vite. Local files / object storage are SourceStore adapter choices; actual adapters and versions are selected in a short implementation spike. Validate model tool calls, structured output, SQL transaction/concurrency behavior, typechecking, build/run on the target platform and local resource footprint before locking dependencies. No multi-runtime support requirement, no production-readiness claim.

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
| Model/tool adapter, clock, ID, logging | shared technical ports and adapters | any role needing the same capability |

Expose narrow functions/services via a public `index.ts` or equivalent. Modules do not import each other's domain internals, SQL tables or adapter implementations. The composition root binds dependencies and concrete adapters; domain code is independent of Bun, database drivers, HTTP and AI vendor SDKs. Use direct calls for synchronous collaboration and the durable commit/dispatch records for asynchronous work. Reuse identical business behavior through its owner; use `shared/` only for stable cross-cutting utilities/ports, not as an ownerless business-services folder. Separate role implementations may compose the same capabilities differently. Do not merge coincidentally similar logic with different intent.

### Persistence boundary

Define stores around domain needs (e.g. BeliefStore, DispatchStore, TraceStore, ReviewStore) rather than a universal CRUD or SQL abstraction. Lifecycle owns the validation and atomic commit boundary: new revisions, head updates, operation dedupe, workspace watermark and ordered outbox commit together, even if implemented behind several internal ports. State-dependent checks belong inside the transaction or an equivalent correct concurrency control boundary. Adapters may use database-specific SQL/migrations; do not force lowest-common-denominator search on memory projections. Source snapshots are independent of the cognition transaction and must be durable before referenced.

Use SQLite for fast local runs and tests; run the same persistence contract suite against the selected production-grade adapter (recommended PostgreSQL) in integration/CI, especially expected-revision races, atomic rollback, dedupe, and ordered outbox replay. A green SQLite suite is not evidence of correct PostgreSQL concurrency. SourceStore can use filesystem or object storage without changing Source IDs or callers. Keep unverified behavior marked as such.

## Cognitive Data Contract (agreed design, executable schema pending)

One canonical schema family in `contracts/cognition/`; shared boundary types and structured model outputs are derived from it. This sketch records the agreed fields and semantics, not an implemented API, storage schema or dependency lock. Product semantics: [product.md](product.md) §2–5. Use opaque stable IDs, a positive integral revision, and a serialized timestamp; exact timestamp/hash encoding and runtime schema library are settled during implementation spike.

```ts
type BeliefKind = "observed" | "asserted" | "inferred"
type BeliefState = "open" | "held" | "retired"
type Confidence = "low" | "medium" | "high"

type BeliefRef = { belief_id: string; revision: number }
type SourceRef = { source_id: string; locator?: string }
type Basis = {
  source_refs: SourceRef[]
  premise_refs: BeliefRef[]
  reason: string
}

type Belief = {
  id: string
  revision: number
  subject: string
  aspect: string
  claim: string
  scope: string
  kind: BeliefKind
  state: BeliefState
  confidence: Confidence
  basis: Basis
  recorded_at: Timestamp
}
type BeliefDraft = Omit<Belief, "id" | "revision" | "recorded_at">

type Source = {
  id: string
  media_type: string
  content_hash: string
  captured_at: Timestamp
  origin: { location: string; version?: string }
  coverage: string
}
```

- `Belief` is one complete immutable revision; identity and head are managed by Lifecycle. `BeliefDraft` is a derived input shape, not another domain entity. Role outputs request mutations; only Lifecycle assigns committed ID/revision/time. State-transition and batch rules are in the Mutation Contract below.
- Four nonempty natural-language dimensions; unknown scope stated explicitly. Kind is fixed across an identity's revisions. Human confirmation of an inference produces a separate concrete assertion, retaining the original inference; new checked evidence alone can change Observed cognition. Correct a misclassified kind with a new identity and a traceable retirement, not a rewritten history.
- References are embedded value objects, not stored entities/relationships. `B-014@2` is the display shorthand for an exact BeliefRef; never resolve it to a moving head. SourceRef points to one immutable capture, optionally a verifiable position in those bytes (no fabricated precision). Source ID is the snapshot identity, not the upstream URL or content hash; new versions can yield new IDs; byte deduplication must preserve independent provenance. No bucket/path fields in the public Source shape. The raw captured bytes, including structured human feedback with identity, target, scope and response, are preserved separately.
- Basis must be nonempty in evidence (at least one real Source or exact premise), include a checkable reason, resolve authorized refs and ultimately trace to Sources without cycles. Observed and Asserted have direct Source evidence; Inferred may use Sources and/or Belief premises. Retrieval similarity and projection relations are not basis or stored cognitive relations. Syntax/shape is checked at boundaries from the same schema; semantic identity, exact-reference existence and lifecycle checks remain owner responsibilities, not an LLM validator.
- Neither role nor UI duplicates canonical schema, revision validation or source resolution. Use one runtime schema and derived types/drafts/tool schemas when feasible; generated artifacts must not become second editable sources. Authorization context is preserved through reads/trace; concrete permission mechanism remains an implementation decision (no new tenancy model implied).

### Initial cognitive contract tests

These refine existing C1/C2/C5/C9/C10/C11/C13 tests; they do not replace or weaken product acceptance. Implement before parallel role development.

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

## Mutation Contract (approved; executable contract pending)

The sole public write boundary is `commit(batch): Promise<MutationResult>`. A producer may compose proposals, but the Lifecycle Manager owns validation, state changes, IDs, transactional ordering and persistence.

```ts
type Mutation =
  | { type: "create"; draft: BeliefDraft }
  | { type: "revise"; target: BeliefRef; draft: BeliefDraft }
  | { type: "retire"; target: BeliefRef; reason: string }
type MutationBatch = {
  operation_id: string
  actor: ActorRef
  root_id: string
  cause_id: string
  mutations: Mutation[]
}
type BeliefChange = { before: BeliefRef | null; after: BeliefRef }
type Commit = {
  operation_id: string
  watermark: number
  actor: ActorRef
  root_id: string
  cause_id: string
  changes: BeliefChange[]
}
```

**Why.** A retry after a lost response asks whether the same write succeeded. A revision conflict means another writer changed the claim under consideration. Automatically retrying against the new head could erase a scoped exception that the original author never saw. We accept a fresh judgment on conflict to preserve that distinction.

- Revise supplies a full next draft, with an exact expected revision; one operation per existing identity in each batch. Retire appends a revision preserving the prior claim/basis and records its retirement reason. Reinforce is Revise; merge is a batch; keep needs no operation. No temporary intra-batch premise references; basis refers to already committed revisions.
- Atomic transaction: validate authorized refs, basis and stable kind, compare expected heads, write immutable revisions, advance heads, record operation idempotency, increment a transactional per-workspace watermark and append the Commit Log/outbox. A sequence allocated before commit is not sufficient for commit order. Return ordered before/after refs matching operations. No LLM or remote SourceStore I/O held in the write transaction.
- Discriminated success with Commit or typed Invalid, Forbidden, Conflict (current head), IdempotencyMismatch, Unavailable. Same operation ID and identical committed request returns the original result; different payload fails. Retry uncertainty with the same operation ID; on conflict reread and reconsider under a new ID. Never silently rebase a semantic change. No hard delete or semantic arbitration.
- Transaction adapter/Unit of Work obtains a connection, binds transaction-local repositories, commits or rolls back, and releases resources. This is a narrow persistence boundary, not an ORM change tracker or a new domain module.

**Verification (C5,C13):** atomic rollback on any failed op, expected-revision race, immutable old refs, duplicate retry and mismatched payload, monotonic concurrent commit order, invalid premise/kind rejection, retire/revise semantics, persistence adapter parity.

## Cognitive Read Contract (approved; executable contract pending)

`search(query: SearchQuery): Promise<ReadResult>`, `inspect(ref: BeliefRef)`, `readSource(ref: SourceRef)`. Search uses natural-language query, optional scope/limit and explicit include_retired; inspect returns exact requested revision plus current head ref, never substitutes it. Authorized source read exposes raw bytes or a bounded representation with coverage. Canonical read implementations belong to the Belief/Source owners; the interface composes them, not copies them.

```ts
type ReadResult = {
  projection: string
  checkpoint: number
  status: "ready" | "partial" | "not_ready"
  coverage: string
  limitations: string[]
  hits: BeliefRef[]
  native_context?: JsonValue
}
type CapabilityDescriptor = {
  name: string
  description: string
  input_schema: JsonSchema
}
```

**Why.** A graph path can explain how two claims connect, while a vector score can suggest which claim to inspect first. Converting both to a shared score would discard the path and imply a ranking we have never calibrated. Callers therefore interpret native results and verify the selected premises.

`listCapabilities()` / `invoke(capability, input)` expose native abilities without forcing algorithms into one score scale. Derive each descriptor and validator from one schema; register concrete tools with the model rather than an untyped generic invoke prompt. Validate exact refs, authorization and budget. Paths/clusters/scores remain retrieval context, not truths. Native outputs must reference authorized canonical revisions.

### Projection sync and freshness

**Why.** Waiting for every index would let the slowest optional adapter stall unrelated investigations. Reading immediately could hide the very change that triggered the run. A required watermark protects that minimum while leaving callers responsible for disclosing incomplete coverage.

Consume Commit Log in watermark order; apply idempotently, advance continuous checkpoint only on success. Rebuild from a consistent canonical snapshot W plus replay after W. Never block all reads on optional projections. Runtime/reader bind required watermark and budget; the model cannot lower those constraints. If a required projection lags, defer or explicitly use a bounded canonical fallback. Optional lag is disclosed; absence is not proof; check actual heads and inspect exact refs. No claim of global snapshot or equal progress.

**Verification (C3,C11,C14):** exact historical reads, source authorization, truthful readiness/coverage, native context and ref validation, ordered retry/checkpoint and rebuild, different lag rates, required versus optional freshness, bounded search. POC one real useful projection plus a minimal second capability/lag test adapter, not several full frameworks.

## Runtime and Runner (approved; executable contracts pending)

Runtime is a deterministic cognitive scheduler. Provider owns external trigger acquisition (PR webhook, doc listener, initialization, human feedback); the provider may request durable dispatch of its own work. Runtime never maps external event formats to providers. The provider's ingestion protocol will be specified next.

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
| Investigator commit | No immediate automatic re-investigation | Eligible maintenance candidates |
| Dream commit | No automatic re-investigation | No immediate self-trigger |
| Scheduled or manual maintenance | No | Bounded work |
| Manual investigation | Explicit seeds | No |

All commits synchronize projections. Maintenance chooses bounded dirty/sampled candidates from prior progress, not all beliefs. Commit consumption progress and durable dispatch admission must not lose work after restart; coalesced batches preserve every causal input reference. Internal dispatch data is not a shared Task contract. Recover pending/interrupted activity with bounded retries and stable mutation operation IDs. At-least-once attempts, idempotent effects, not exactly-once execution. If a prior attempt already committed, recover its result instead of blindly recomputing under the same ID. Prefer a single final atomic batch per bounded cognitive run in POC.

### Runner and service calls

```ts
interface Runner {
  run<T>(
    invocation: InvocationContext,
    operation: (context: ExecutionContext) => Promise<T>
  ): Promise<T>
}
// Runtime / CLI / test calls the same application service:
await runner.run(invocation, ctx => investigator.investigate(input, ctx))
```

**Why.** CLI, tests and scheduled work need the same cancellation and tracing behavior. Wrapping a typed call lets them share that behavior without maintaining a second payload schema for every service. The trade-off is that recovery must rebuild the call from durable inputs.

Invocation state contains stable task/dispatch ID, root/cause and causal event references, actor, budget and required watermark where applicable. Runner adds unique run ID per attempt, run-bound tracing, cancellation/timeout signal; module-specific inputs remain on their own public service contracts. Root/cause links may cross tasks and batches; preserve multi-parent input links, not a fictitious single parent. Runner records start/outcome and cooperatively enforces budget/cancellation; Runtime owns retry/concurrency. It does not inspect service arguments, discover dependencies, route targets through a universal registry, or run the role's internal Agent loop. A callback is not durable data: Runtime reconstructs calls from its private dispatch records on recovery. Remote adapter calls can later use the same application port; network failures/cancellation require their own semantics.

### Dependency injection and resource lifetime

**Application-scoped Services + Execution-scoped State + Explicit Dependency Injection.** A composition root (handwritten TypeScript, akin to generated Go Wire wiring) creates adapters and service instances, then injects concrete dependencies via constructors or explicit factory functions. Logical module boundaries need not be separate services. Default one reusable, concurrency-safe instance per application process; a non-reentrant implementation may use an explicit factory. No mutable global run state, dependency reflection, Service Locator or generic DI container.

**Why.** If only Investigator needs a sandbox, adding it to the shared run context couples every caller to its lifecycle. Injecting a factory keeps that cost local and allows concurrent runs to use isolated sandboxes. The consuming operation must handle cleanup even on cancellation.

| Lifetime | Construction and disposal responsibility | Examples |
|---|---|---|
| Application | Composition root; close on shutdown | DB pool, object-storage client, model gateway, source/repository adapters, stateless services and factories |
| Execution | Runner supplies run context; module/assembled operation owns its private resource factory and cleanup | Agent session, sandbox, temporary workspace, cancellation |
| Transaction | Persistence adapter / Unit of Work; short transaction and release | Transaction-local database session/repositories |
| Transient | Caller when needed | Pure builders or local helpers |

Inject instance for long-lived shared resource; inject factory for per-call resource. Module author specifies dependencies, composition root chooses implementation, module uses and releases temporary resources (including on error). Do not force module-specific resources into ExecutionContext or Runner; never hold a DB transaction across model calls. Concurrent workers share Services, not Agent sessions, mutable state or database transaction sessions. Cognitive roles query via Cognitive Interface and mutate via Lifecycle, not directly via canonical repositories.

### Independent execution

Every cognitive module must be independently executable, testable and replaceable without requiring the full Runtime or unrelated cognitive modules to run. Application ports are the same for automatic, manual/CLI and test invocation. Compose real or test adapters through the same root; do not bypass the canonical boundary. Deliver at least one runnable acceptance fixture per module. Provide a one-command local environment startup (and per-module run entry) when code lands; starting the system makes services ready, it does not fabricate investigations. Listeners and sync background loops start where needed.

**Verification (C13,C14; module acceptance):** quantity OR time, no lost dispatch after restart, no self-trigger, concurrent runs with isolated state, bounded retries/cancellation, required checkpoint, real mutation idempotency, same service entry via CLI/test/Runtime, one independently runnable fixture per module, end-to-end causal trace. Concrete queue, worker and CLI implementation remains ARD work.

## Instrumentation and Trace (approved boundary; concrete storage/adapter pending)

Execution instrumentation is a horizontal shared capability, not a new cognitive role or a second knowledge system. Distinguish Belief provenance (basis DAG) from Run history (what actually happened). One user-visible trace must span multiple runs, batches, reads, commits and feedback; a ticket anchors an exact committed Belief and judgment trace.

**Why.** A later index rebuild can change which candidates a query returns even when the cited revisions survive. Saving only the winning references would lose what the reviewer needs to check for overlooked alternatives. Retaining bounded read snapshots costs storage and requires the same access controls as the underlying material.

- Shared Trace Recorder records append-only per-run events with run ID/sequence and call IDs (parallel calls may interleave): start, actual call input/output/failure, judgment, end. Instrument Runtime, cognitive reads, model gateway, Lifecycle and Review boundaries at execution time, not after the fact. Reuse actual immutable Commit refs (operation ID/watermark) rather than clone the domain record.
- Record each actual ReadResult snapshot including native context, projection checkpoint/readiness, capability/implementation version and query; return a trace ref to the caller alongside the result via instrumentation wrapper. Projection's own return schema remains unwrapped. Later replay reads the recorded result, never re-queries the current projection to fake history. Preserve actual bounded model inputs/outputs/config, exclude secrets. Record failures as well as success.
- Judgment records actual used Belief/Source/read-trace refs, short checkable rationale and missing information. Verify supplied refs were available in actual run context with permissions; distinguish candidates from adopted premises. Never claim access to private model cognition. Trace refs and snapshots are operational data, not Beliefs or persistent semantic relation types.
- Preserve source permissions on traversal, revision identity, exact historical read and unavailable/redaction states. Publish Review only when necessary committed evidence and durable trace are present; trace write failure after canonical commit cannot undo the commit. Recover linked outcome via operation ID; surface incomplete traces without fabricated detail.

Recorded replay, not identical LLM re-execution, is POC acceptance. Consider OpenTelemetry for operational spans/clients/export later; it is not the provenance model or proof of semantic replay.

**Verification (C9,C12,C16):** trace from actual review through used reads, native snapshot and revisions to original source, newly changed projection does not alter old replay, failed call visible, unauthorized source withheld, feedback bridges old and new runs, committed mutation reconciles with trace. Concrete Trace Contract and instrumentation adapter/storage details remain ARD work.

## Contracts before parallel work

Executable schema/contract suites are next, not already implemented. Preserve C1–C16 from product rationale; additional checks above refine them.

| Boundary | Status | Owner handoff |
|---|---|---|
| Cognitive Data and Mutation | Approved design; implement schemas and atomic store suite | Core |
| Cognitive Read and projection sync | Approved design; one useful projection and lag test | Memory |
| Runtime/Runner, service wiring, dispatch recovery | Approved boundary; choose persistence/CLI implementation | Acquisition/Runtime |
| Provider / Source capture | Next contract: exact SourceStore and service input/output, admission recovery | Acquisition/Runtime |
| Investigator and Dream | Role semantics and common reads/mutations defined; role input/limits and scenarios next | Cognitive Intelligence |
| Instrumentation/Trace; Review and feedback | Trace requirements established; detailed review/feedback and trace persistence interfaces pending | Cognitive Experience |

## Planned repository layout

Create directories only with meaningful files. `contracts/` owns executable schemas, types and public boundary contracts; link here rather than duplicate implemented shapes. `src/modules/` contains domain owners; public services and ports, no mandatory empty layers. `src/shared/` contains stable technical utilities/ports; `src/infrastructure/` adapters; `src/runtime/` scheduling plus thin Runner; `src/main.ts` composition root (split wiring by module if needed). `web/` consumes public contracts. `tests/` contract, integration and boundary tests; `evals/` fixed scenario fixtures. No duplicate editable domain schema, business behavior or scaffolding-only directory.

## Open implementation decisions

Next approve Provider Contract, role-specific service input/fixtures, and detailed Review/Feedback protocol. ARD/spikes establish storage adapters and physical schema, concrete dispatch recovery and queue, projection implementation, trace persistence and OpenTelemetry decision, model gateway/tool support, authorization, budgets, owner mapping, fixtures and actual milestone dates. No generic execution framework, remote transport, dynamic plugin loader, DI reflection or code generation requirement for POC. Choose dependencies only after verifying actual Bun behavior and adapter contracts. Human-approved product acceptance remains fixed.
