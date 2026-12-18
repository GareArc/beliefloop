---
name: onboard
description: Guide a teammate taking ownership of a BeliefLoop module or track. Use when they introduce their assignment ("我负责 Investigator", "我接手 Dream", "I'm taking over Memory Projections") or ask how to get started. Lead with a visual map of responsibilities, then give a read-only, repository-grounded implementation proposal.
---

# Module onboarding

Use the teammate's language. A module name is enough. Infer it from the request and match it against the current boundary map and vocabulary. If several modules fit, offer the likely choices and ask one focused question. For a named track, cover its shared boundary and suggest one starting module. Follow a more specific request directly when ownership is incidental.

## Find the evidence

1. Start with [AGENTS.md](../../../AGENTS.md), the [vocabulary](../../../CONTEXT.md) and the relevant sections of [architecture](../../../docs/architecture.md). Find the M1–M8 boundary, independent fixture and handoff checks in [module acceptance](../../../docs/modules.md). Identify adjacent modules and open decisions. Module IDs do not assign people.
2. Follow the relevant rationale, scenarios and acceptance criteria in [product design](../../../docs/product.md) and applicable [invariants](../../../docs/constitution.md). Read only the sections needed for this assignment.
3. Check current executable contracts, public entry points, tests and fixtures where present. Check the linked task if supplied and accessible. Flag gaps or conflicts, including any difference between documented intent and working code. Never invent a signature, command, decision rationale or owner.

## Give one concise briefing in chat

Cite repository paths and headings or symbols next to the decisions they support. Distinguish **approved design**, **implemented behavior**, **proposal** and **open question** wherever they could be confused.

### Lead with a responsibility map

After one sentence on purpose, draw one compact diagram in chat by default. Use a fenced Mermaid flowchart when the client renders it. In terminals or when rendering is uncertain, use a monospaced text diagram with arrows and branches. Respect requests for text only.

- Center the assigned module or track. Mark it “You own” in the teammate's language and put two or three short actions inside its boundary. Keep delegated work outside, beside its actual owner.
- Show the caller or trigger, key dependencies and where the result goes. Label arrows with the action and data or contract crossing the boundary. Distinguish calls from returned data and asynchronous events. Keep parallel dependencies on separate branches.
- Draw only the relationships needed for the example below. Use current repository evidence, cite the relevant section beneath the diagram and label the diagram's status. Keep unconfirmed connections out of the approved flow. Never rely on color alone.
- Check that a teammate can point to what starts the work, what they implement and what they hand off. Keep the layout narrow enough for chat.

### Explain the map

- **Design rationale.** Explain the constraint behind the most important ownership boundary. Avoid repeating the diagram as prose.
- **One worked example.** Follow a real repository scenario or a clearly labeled hypothetical. For each important handoff show who calls whom, the contract and a concrete input or output. Include one failure or uncertainty and how to verify the outcome.
- **Minimal implementation.** Recommend a small first slice using existing capabilities. Explain one consequential trade-off. Challenge any assumption that conflicts with the evidence or adds unnecessary complexity.
- **Coordination.** Identify what can start independently and which unresolved decisions block integration. Pair each blocking question with the relevant module owner or track.
- **First deliverable.** Give the first action and a runnable target or test plan. Link applicable acceptance IDs and describe observable pass conditions for the main case and a counterexample. Report which checks actually exist.

Keep the briefing in chat. Do not modify files, create issues or start implementation during onboarding. If the teammate wants a scoped task next, use [specify](../specify/SKILL.md) with the agreed slice.
