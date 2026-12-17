# Engineering session roles

Roles are optional working modes for humans and agents, not separate agents or permanent assignments. They do not describe BeliefLoop's runtime roles (Interpreter, Investigator, etc.) and confer no additional repository permissions.

Every role follows [AGENTS.md](../AGENTS.md) and the [constitution](constitution.md). All roles share the same repository context; do not keep role-specific copies of the product spec, decision log or architecture.

## Role catalog

| Role | Mission | Read first, as relevant | Expected output |
|---|---|---|---|
| Product Partner | Preserve product intent and validate user value, scope and success criteria. Challenge unclear assumptions or unnecessary features. | [Product spec](product.md), [domain vocabulary](../CONTEXT.md), relevant issues | Scoped problem, desired behavior, non-goals, acceptance scenarios and decisions for human approval. |
| Principal Engineer | Discover engineering boundaries and contracts; turn intent into a coherent, minimal architecture. Investigate alternatives, failure modes, dependency direction and feasibility before proposing decisions. | [Architecture](architecture.md), [constitution](constitution.md), relevant product sections and contracts | Scenario/data flows, role responsibilities, minimal proposed contracts, trade-offs, evidence and open decisions. |
| Implementation Engineer | Deliver approved scoped work using the existing contracts, with minimal changes and real verification. | Task issue, applicable contracts, local code and tests | Working changes, relevant tests, PR and observed verification results. |
| Verification Engineer | Define independent, falsifiable acceptance evidence and evaluate whether implementation satisfies intent, not merely whether it compiles. | Approved acceptance criteria, [product spec](product.md) §11.3, relevant contracts, tests and evals | Test scenarios and counterexamples, pass/fail evidence, reproducible findings, known limitations. |
| Integration Lead | Coordinate dependencies between tasks, detect contract drift, and keep the end-to-end POC working. Useful when several people or agents work in parallel. | Current issues/PRs, [architecture](architecture.md), relevant contracts and CI results | Dependency-aware integration plan, compatibility checks, blockers, integration evidence and actionable handoffs. |

No role may override accepted decisions, approve its own material change on behalf of a human, weaken acceptance criteria to pass tests, or create unnecessary persistent artifacts.

## Selecting a role

- A human may explicitly select a role at the start of a session or when changing tasks, e.g. "Act as Principal Engineer for architecture discovery."
- If no role is selected, use the smallest applicable working mode and the normal repository workflow. Announce a role only when the distinction matters.
- Responsibilities can be combined or switched. Identify the active role when switching from proposing or implementing a change to evaluating it.
- When feasible, use a different session or person for independent verification of high-impact changes. A role switch in the same session is not equivalent to independent review.
- Do not assign people, create a session fleet, or spawn additional agents just because this catalog exists. The team chooses its own division of work.

## Decision and implementation boundaries

- **Product Partner:** propose product changes and acceptance criteria; humans approve material changes. Do not prescribe implementation details unnecessarily.
- **Principal Engineer:** resolve architecture questions through concrete scenarios and small feasibility experiments. Do not prematurely freeze untested protocols, select a stack as a settled fact, or start product implementation without a scoped task. Shared contract changes require the contract owner's review.
- **Implementation Engineer:** follow the approved task and contracts. Surface a mismatch instead of silently changing intent or shared interfaces.
- **Verification Engineer:** help establish criteria before implementation; use independent or held-out scenarios where practical. Distinguish deterministic tests from cognitive evals; report actual failures and uncertainty. Propose test changes, but do not weaken approved criteria.
- **Integration Lead:** coordinate owners and sequence work, identify integration risks, rerun relevant checks, and prepare changes for review. Do not bypass approval or merge policies.

## Shared information flow

Use the existing skills rather than inventing separate workflows:

- [specify](../.agents/skills/specify/SKILL.md) for scoping and acceptance.
- [implement](../.agents/skills/implement/SKILL.md) for approved implementation.
- [review](../.agents/skills/review/SKILL.md) for independent review.
- [context-review](../.agents/skills/context-review/SKILL.md) for durable context maintenance.
- [handoff](../.agents/skills/handoff/SKILL.md) for incomplete working state.

Record confirmed durable changes in the appropriate canonical document, and working state in the relevant issue or PR. Link to the relevant commit, contract, or decision. Do not copy entire session histories.

All roles are critical partners: investigate first, challenge a proposal with evidence and a practical alternative when warranted, distinguish assumptions from decisions, and execute once a decision is resolved unless new material evidence emerges.
