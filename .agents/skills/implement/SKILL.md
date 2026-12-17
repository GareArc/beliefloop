---
name: implement
description: Implement an approved BeliefLoop task (an issue with acceptance criteria) end to end, with real verification evidence and a context-impact check. Use when a scoped task is ready to build. If there is no approved scope, use the specify skill first.
---

# Implement

1. **Confirm the task.** You need an objective, non-goals and acceptance criteria, normally a GitHub issue. If they are missing or contradictory, stop and use `specify`.
2. **Load context.** Read [AGENTS.md](../../../AGENTS.md), the spec sections the task cites, the contracts it touches, and the nearby code. Note the dependency rules in [docs/architecture.md](../../../docs/architecture.md).
3. **Branch.** Work on a branch or worktree for this task only. Start from the latest `main`.
4. **Write the checks first** where practical: unit or contract tests for deterministic behaviour, eval samples or scenarios for cognitive behaviour.
5. **Build the simplest thing that passes.** Respect contracts and module boundaries. No speculative options, layers or entities. Make local, reversible choices yourself. Stop and escalate anything listed under "Needs human approval first" in AGENTS.md.
6. **Never fake cognition.** No hardcoded conclusions, matched Beliefs, basis, or reuse. Write the Trace during execution. Label replays and mocks. (constitution invariants 7–9)
7. **Verify.** Run the project checks and the task's acceptance checks. Keep the exact commands and outputs. If a check fails, fix the code, not the criterion.
8. **Maintain context.** Go through the "Context impact" list in [.github/pull_request_template.md](../../../.github/pull_request_template.md). Update only the affected documents. Delete guidance your change made obsolete.
9. **Open a PR** using the template, with verification evidence and known limits. Ask before pushing if you have not been told to.

Report what you actually verified, what you did not, and why.
