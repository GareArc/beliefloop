---
name: context-review
description: Audit BeliefLoop's active project context (AGENTS.md, CONTEXT.md, docs/, skills, contracts) for obsolete, duplicated, contradictory, or missing guidance, and propose the smallest fix. Use periodically, after a milestone, after a large merge, or when agents keep misunderstanding the same thing.
---

# Context review

1. **Run the deterministic checks:** `python3 scripts/check_docs.py` and `python3 scripts/check_boundaries.py`. Fix what it reports first.
2. **Compare docs with reality.** For each claim in [docs/architecture.md](../../../docs/architecture.md) and [AGENTS.md](../../../AGENTS.md), check the code: components marked implemented or proposed, commands that still work, directories that exist.
3. **Look for drift:**
   - **Obsolete:** guidance about removed code, finished plans, resolved open decisions still listed as open.
   - **Duplicated:** the same fact in two places. Keep it in its one home and link to it.
   - **Contradictory:** two documents, or a document and the code, disagree. Do not pick a side if it touches product intent. Raise it.
   - **Missing:** look at recent PR review comments and issues for repeated agent mistakes. Each repeat suggests a missing constraint, test, or term.
4. **Propose fixes as one PR.** Prefer deleting and linking over adding. A good context review usually removes more lines than it adds. Changes to `docs/product.md` or `docs/constitution.md` need human approval.

Report what you checked and what you could not check. Semantic consistency cannot be fully verified by any tool; say where your review relied on judgment.
