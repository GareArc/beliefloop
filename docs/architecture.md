# Architecture

**Status: proposed POC design baseline v0.4. No implementation yet.** The rationale and semantics are canonical in [product.md](product.md) §2–11. This file is the concise interface map; replace status with code pointers as modules land.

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

## Contracts before parallel work

Define runtime-validated types/schemas and executable tests first. Review shared changes with owners.

| Boundary | Spec | Initial contract tests |
|---|---|---|
| Belief, exact refs, SourceStore | §2 | shape, missing refs, binary round-trip, authorized read |
| Mutation Batch / Commit / outbox | §5 | idempotency, atomic conflict, immutable history |
| Trigger / Provider / Task | §6, §8.1 | time/count, retries, no recursive task loop |
| Projection sync / read | §7 | ordering, lag, rebuild, freshness, exact inspect |
| Investigator / Dream | §6.3, §8.2, §8.4 | scoped retrieval, bounded budgets, output mutations, retire/history |
| Trace / Review / Feedback | §8.3, §10 | actual used refs, source traversal, same record board/ask, concrete feedback reuse |

## Planned repository layout

Create directories when first real files arrive: `contracts/` schemas/types and contract tests; `src/` roles, runtime and adapters; `web/` workbench; `tests/` integration; `evals/` fixed samples and runner. Use in-process adapters before considering plugins or services.

## Open implementation decisions

Language/framework; runtime contract format; persistence and SourceStore implementation; first projection and lag test adapter; LLM provider/prompt/cost; worker and batch limits; review ranking and owner mapping; contract/module owners; authorized evaluation sources and dates. These are not product decisions or blockers to contract design. Set owners and settle the choices needed for each vertical slice before implementation; the rest can change after POC evidence. See §11 C1–C16. No fixed technology imposed.
