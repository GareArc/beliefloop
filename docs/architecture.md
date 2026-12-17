# Architecture

**Implemented: nothing yet.** Everything below is the logical architecture proposed by the spec ([product.md](product.md) §6–§8). Mark each component as implemented here when code for it lands, and point to that code. Do not copy detail that the code or contracts already state.

## Logical components

| Component | Responsibility | Reads through | Writes through | Spec | Status |
|---|---|---|---|---|---|
| Source intake | Record an authorized input with a stable reference, location, version and coverage. | — | Belief Space (sources only) | §2.5, §8.1 | Proposed |
| Interpreter | Source → grounded Belief Proposals. | Cognitive Interface | Lifecycle Manager | §6.2 | Proposed |
| Lifecycle Manager | Validate and apply Proposals as new revisions. Gate human confirmation. Emit change events. | Belief Space | Belief Space | §5.2 | Proposed |
| Belief Space | Canonical Beliefs, revisions, sources. | — | — | §2.6 | Proposed |
| Memory Projection | Derived, rebuildable index for candidate retrieval. | Lifecycle change events | Its own index only | §7.1, §7.2 | Proposed |
| Cognitive Interface | `search` and `get` / `inspect`. Verifies every hit against Belief Space. | Projections, Belief Space | — | §7.3 | Proposed |
| Investigator | Relevant Beliefs → inferences, comparisons, questions, Trace. | Cognitive Interface | Lifecycle Manager, Trace store | §6.3 | Proposed |
| Trace store | Run records with exact references, written during execution. | — | Its own records | §10.2 | Proposed |
| Delivery / Feedback | Show questions to people. Record their feedback as a new Source. | Trace, Cognitive Interface | Source intake | §6.4, §8.3 | Proposed |
| Workbench UI | Activity → Judgment → Trace → Source / Belief → Feedback → Revision → next Judgment. | Read APIs over the above | Feedback path | §10.1 | Proposed |

## Dependency rules

These follow from the invariants in [constitution.md](constitution.md) and should become automated checks once code exists.

- Only the Lifecycle Manager writes Beliefs.
- Interpreter and Investigator read cognition only through the Cognitive Interface. They never import a projection or storage module directly.
- Interpreter and Investigator do not depend on each other. They share only the Proposal and reference contracts.
- Projections depend on Belief Space change events, never the reverse. Deleting and rebuilding a projection must not change any Belief ID, revision or basis.
- The UI reads records. It never asks a model to generate sources, traces or history for display.

## Main flows

- **New signal:** spec §8.1. Record source → Interpreter → Lifecycle → projection refresh → Cognitive Interface search → Investigator → Lifecycle → Trace → surface a question only if worthwhile.
- **Feedback:** spec §8.3. Record feedback as a Source → Interpreter → Lifecycle with confirmation → projection refresh → Investigator re-checks the affected scope. Later events retrieve the new revision.
- **Reuse experiment:** spec §9.5. The same held-out event, run before and after feedback, with only the Belief snapshot changed.

## Contracts to agree before parallel work

Each needs a named owner and an executable form (types or schemas plus contract tests). None exist yet.

| Contract | Spec basis | Acceptance served |
|---|---|---|
| Belief, revision, and reference format (`B-x@n`) | §2.2–§2.4 | C2, C5 |
| Source and evidence reference | §2.5 | C1, C9 |
| Belief Proposal and Lifecycle result | §5, §6.4 | C5, C11 |
| Interpreter input and output | §6.2, §6.4 | C1, C2, C11 |
| Investigator input and output | §6.3, §6.4 | C3, C4, C11 |
| Cognitive Interface (`search`, `get` / `inspect`) | §7.3 | C3, C11 |
| Trace run record | §10.2 | C6, C9, C12 |
| Feedback record | §4.3, §8.3 | C5, C6, C10 |

## Planned repository layout

Create each directory when its first real file arrives. Do not add placeholders.

- `contracts/`: shared schemas and types, and their contract tests.
- `src/`: Interpreter, Investigator, Lifecycle Manager, Cognitive Interface, projections, storage.
- `web/`: workbench UI.
- `tests/`: unit and integration tests.
- `evals/`: the 6–10 fixed cognitive eval samples and their runner (§11.3).

## Open decisions

Recorded as open, not decided. Resolve each before the work that depends on it.

| Decision | Notes |
|---|---|
| Language and framework for backend and UI | The spec allows Dify Workflow or a light service (§11.1). One language across backend and contracts would make types shareable. |
| Contract format | Typed code with runtime validation, or JSON Schema with generated types. |
| Persistence for Belief Space | Must support immutable revisions and exact references. A single embedded database is enough for the POC. |
| First projection | The simplest retrieval that passes C3. Must be rebuildable to prove C11. |
| LLM provider, models, and call budget | Budget is unknown (§11.1). Eval reruns need a fixed model and config. |
| Process model | One process with plain function calls is the default the spec suggests. |
| Contract owners and module owners | Needed for review rules and CODEOWNERS. Team size is unknown. |
| Schedule | The 18-day plan in §11.2 has no start date yet. |
| Source material for the two demo scenarios | Must be authorized and sanitized. |
| Where the spec is edited | This repo holds the canonical copy from v0.3. The concept site may drift. |
