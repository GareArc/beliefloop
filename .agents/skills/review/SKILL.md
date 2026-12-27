---
name: review
description: Review a BeliefLoop pull request or diff against product intent, invariants, shared contracts, architecture boundaries, and the task's acceptance criteria. Use before merging any change, or when asked to review, audit, or check work done by another agent.
---

# Review

Inputs: the diff, its PR description, and its issue. Read [AGENTS.md](../../../AGENTS.md), then only the spec sections, contracts and code the change touches.

Check, in order of severity:

1. **Acceptance.** Does the change meet every criterion in its issue? Is there real evidence: commands run, outputs, eval results? Were any tests or criteria weakened, skipped, or quietly rewritten?
2. **Invariants.** Any break of [docs/constitution.md](../../../docs/constitution.md): a second cognitive record, a new knowledge type, a write that bypasses the Lifecycle Manager, a projection treated as truth, a Belief whose content changes, a present state shown as what a run saw, a trace built after the fact, or a hardcoded conclusion.
3. **Contracts.** Is a shared contract changed? If so, did its owner review it, and do the contract tests still pass against the latest `main`?
4. **Boundaries.** Dependency rules in [docs/architecture.md](../../../docs/architecture.md).
5. **Necessity.** Does every new entity, field, enum, service or abstraction name the acceptance criterion it serves? Flag speculative generality and scope creep.
6. **Correctness.** Bugs, unhandled unknown inputs, invented defaults for missing data.
7. **Context.** Did the PR update exactly the documents it affected, and remove obsolete guidance?

Verify each finding against the code before reporting it. For each finding give the location, what is wrong, the concrete failure or consequence, and a fix. Separate blocking issues from suggestions. Say plainly if you found nothing.
