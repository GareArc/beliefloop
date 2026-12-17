---
name: handoff
description: Write a concise handoff so another agent or session can continue BeliefLoop work without this conversation. Use when pausing, switching agents (Claude Code, Codex, ChatGPT), or passing a task to someone else.
---

# Handoff

First, put anything durable where it belongs: decisions in their canonical document, scope changes in the issue, new terms in [CONTEXT.md](../../../CONTEXT.md). A handoff carries working state only. It is never the only record of a decision.

Then post the handoff as a comment on the PR, or on the issue if there is no PR. Do not commit it as a file. Use this shape:

```markdown
## Handoff

**Task:** <issue link> and its objective in one sentence.
**Where:** branch `<name>` at commit `<sha>`; PR <link or "none">.
**Decisions and contracts that matter:** links to the documents, contracts or comments. No restating.
**Done:** what is finished.
**Verified:** commands run and their actual results. What is not verified.
**Next:** the next concrete step.
**Open questions and blockers:** who needs to answer each one.
```

Write it for a reader who has not seen your conversation, your local memory, or your machine. Link; do not paste long content.
