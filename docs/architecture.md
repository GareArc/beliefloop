# Architecture

**Status: POC product baseline v0.4; initial engineering design agreed. No implementation or executable contracts yet.** The rationale and product acceptance are canonical in [product.md](product.md) §2–11; this file owns the engineering boundary map and agreed design before code lands. Replace contract sketches with links to executable definitions when implemented.

![Architecture](../assets/brand/architecture.svg)

| Component | Reads / receives | Owns / writes | Contract / acceptance |
|---|---|---|---|
| Provider (Listener, Collector, Interpreter) | external/init/feedback Trigger; authorized source | SourceStore; candidates via Mutation Batch | §2.5, §6.2 / C1–2 |
| SourceStore | raw authorized bytes + metadata | immutable blobs, stable Source refs; authorized read | §2.5 / C1,C9 |
| Lifecycle Manager | Mutation Batch (operation ID, expected revision, cause) | atomic canonical revisions + heads + ordered durable outbox; typed conflict/rejection | §5.2 / C5,C13 |
| Belief Space | Lifecycle commits | canonical identities, revisions, basis | §2 / C2,C5 |
| Projections | ordered changes, rebuild snapshot | own derived index + durable checkpoint only | §7.1–2 / C11,C14 |
| Cognitive Interface | search/inspect/read_source; optional capabilities | canonical refs + checkpoint/coverage/native context; no cognitive writes | §7.3 / C3,C14 |
| Runtime | external/feedback batch, commit seeds, bounded maintenance timer | task IDs, root/cause, retry/budget and required watermark | §8.1 / C13 |
| Investigator | task seed, Cognitive Interface | Mutation Batch, actual Trace, optional review candidate | §6.3, §8.2 / C3–4,C8 |
| Dream | bounded dirty neighborhood / sampled maintenance task | Mutation Batch, actual Trace; retain independent claims | §8.4 / C15 |
| Trace | execution events, input/used/output refs | immutable run records, exact provenance | §10.2 / C9,C12 |
| Review delivery + Board | committed finding ref and Trace | searchable Review Request; optional proactive delivery; feedback as Source via Provider | §8.3 / C16 |
| Workbench | authorized Board, Trace, inspect, history | human feedback through Provider, not direct edit | §10 / C6,C9,C16 |

## Dependency rules

- Only Lifecycle Manager writes canonical cognition. No provider, worker, projection, UI or feedback path bypasses it.
- SourceStore preserves raw bytes independently; store stable references, never assume a mutable URL is an immutable snapshot.
- Investigator and Dream query through Cognitive Interface; distinct role implementations, shared mutation and reference contracts. Provider need not query cognition.
- Projections consume ordered change events independently; they can be rebuilt from canonical snapshot plus replay. Required watermark is per task, actual read refs/coverage are recorded; no mandatory wait for optional projections.
- Runtime batches external events by time OR count; origin/cause/dedupe/budget limit internal loops. Concurrent workers rely on atomic batches and expected revisions, not shared conversation.
- Review Request is workflow, not a knowledge model. All review channels anchor the same record. UI presents real records, not reconstructed justifications.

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
| Task admission, batching, scheduling | runtime / Trigger and Task contracts | external providers, investigation, maintenance, feedback |
| Execution trace capture and lookup | trace / shared recording and query capability | Investigator, Dream, runtime, review and UI |
| Review and feedback workflow | review / Review Request and feedback entry | Investigator, human/agent reviewers; feedback delegates to Provider |
| Model/tool adapter, clock, ID, logging | shared technical ports and adapters | any role needing the same capability |

Expose narrow functions/services via a public `index.ts` or equivalent. Modules do not import each other's domain internals, SQL tables or adapter implementations. The composition root binds dependencies and concrete adapters; domain code is independent of Bun, database drivers, HTTP and AI vendor SDKs. Use direct calls for synchronous collaboration and the existing durable change/task contracts for asynchronous work. Reuse identical business behavior through its owner; use `shared/` only for stable cross-cutting utilities/ports, not as an ownerless business-services folder. Separate role implementations may compose the same capabilities differently. Do not merge coincidentally similar logic with different intent.

### Persistence boundary

Define stores around domain needs (e.g. BeliefStore, TaskStore, TraceStore, ReviewStore) rather than a universal CRUD or SQL abstraction. Lifecycle owns the validation and atomic commit boundary: new revisions, head updates, operation dedupe, workspace watermark and ordered outbox commit together, even if implemented behind several internal ports. State-dependent checks belong inside the transaction or an equivalent correct concurrency control boundary. Adapters may use database-specific SQL/migrations; do not force lowest-common-denominator search on memory projections. Source snapshots are independent of the cognition transaction and must be durable before referenced.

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

- `Belief` is one complete immutable revision; identity and head are managed by Lifecycle. `BeliefDraft` is a derived input shape, not another domain entity. Role outputs request mutations; only Lifecycle assigns committed ID/revision/time. Exact state-transition and batch rules belong to the next Mutation Contract.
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

## Contracts before parallel work

Define runtime-validated types/schemas and executable tests first. Review shared changes with owners.

| Boundary | Spec | Initial contract tests |
|---|---|---|
| Belief, exact refs, SourceStore | §2 and Cognitive Data Contract above | CD-01–CD-10 |
| Mutation Batch / Commit / outbox | §5 | idempotency, atomic conflict, immutable history |
| Trigger / Provider / Task | §6, §8.1 | time/count, retries, no recursive task loop |
| Projection sync / read | §7 | ordering, lag, rebuild, freshness, exact inspect |
| Investigator / Dream | §6.3, §8.2, §8.4 | scoped retrieval, bounded budgets, output mutations, retire/history |
| Trace / Review / Feedback | §8.3, §10 | actual used refs, source traversal, same record board/ask, concrete feedback reuse |

## Planned repository layout

Create directories only when meaningful files arrive. `contracts/` holds executable schemas, types and public cross-module contracts; organize by boundary. `src/modules/` holds domain owners (belief, source, provider, memory, investigator, dream, trace, review); use domain/application/ports/public entry point as needed, not empty mandatory layers. `src/shared/` contains genuinely shared utilities/technical ports; `src/infrastructure/` contains persistence, storage and external SDK adapters; `src/runtime/` owns task orchestration; `src/main.ts` is the composition root. `web/` shares public contract types without backend internals. `tests/` holds contract, integration and architecture boundary checks; `evals/` fixed samples and runner. Add import boundary checks when code exists. No duplicate domain data models, service implementations or scaffolding-only directories.

## Open implementation decisions

Next: executable Cognitive Data Contract and shared Mutation Contract (operation semantics, atomicity, concrete concurrency/idempotency tests); then read, runtime, role, and trace/review contracts. Choose the recommended libraries/adapters and versions after spike; physical schema/migrations, first projection and lag test adapter, LLM provider/prompt/cost, worker and batch limits, review and owner mapping, contract/module owners, authorized evaluation sources and dates remain open. Assign owners and agree one shared golden scenario before parallel coding. Do not conflate approved product semantics or stack direction with proven implementation; see §11 C1–C16.
