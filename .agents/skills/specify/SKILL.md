---
name: specify
description: Turn a BeliefLoop feature request, bug, or idea into a scoped task with objective, non-goals, and checkable acceptance criteria, challenging weak assumptions on the way. Use before any non-trivial implementation, or when a request is vague, large, or touches a shared contract.
---

# Specify

Goal: a task another agent can implement without this conversation.

1. **Load context.** Read [AGENTS.md](../../../AGENTS.md). Read only the spec sections ([docs/product.md](../../../docs/product.md)), contracts, code and issues the request touches. Find the owning module and existing reusable capabilities before proposing new ones. Search open and closed issues for overlap.
2. **Find what it serves.** Name the POC acceptance criteria (C1–C16, product design §11.3) or spec section this advances. If it serves none, say so. It is probably out of scope (spec §12).
3. **Challenge.** Check the request against the invariants in [docs/constitution.md](../../../docs/constitution.md) and the open decisions in [docs/architecture.md](../../../docs/architecture.md). For each real problem, state what is wrong, the evidence, the consequence, and a simpler alternative. Do not invent objections.
4. **Answer what you can.** Investigate the code and docs before asking. Ask the human only what they alone can decide: product intent, priorities, ownership.
5. **Write the task** in the shape of [.github/ISSUE_TEMPLATE/task.md](../../../.github/ISSUE_TEMPLATE/task.md):
   - Acceptance criteria must be checkable and name their level: unit, contract, cognitive eval, or integration scenario.
   - Cognitive behaviour needs eval or scenario criteria, not only unit tests.
   - List every shared contract the task reads or changes.
   - Mark assumptions as assumptions.
6. **Get approval.** Show the draft. Create the GitHub issue only after the human approves it.

Approved acceptance criteria are fixed. Later agents may add or strengthen them, never weaken them.
