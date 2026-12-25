# Duplicate Tickets: before and after

The [diagnostic](https://github.com/GareArc/beliefloop/blob/diag/duplicate-tickets/evals/diagnostics/duplicate-tickets/report.md) showed that one conflict led to many Tickets. The final review now compares a question with the open Tickets. This repeats the same development example on the changed runtime and looks at both sides: what still repeats, and what was wrongly held back.

**Development material.** The comparison was tuned on candidates of this very example. It can show that the mechanism works here, and says nothing about unseen material.

## Method, fixed before the first run

- **The same run**: `bun run investigate:demo --out <dir>` with the settings of the reproduction. Both roles on, no flags. Same document, pull requests, comments and conclusion. The script moves the clock past the quiet window.
- **At least two runs**, and every finished one is reported. Nothing is repeated because of its result.
- **Pairs of published questions** in one of the four categories of the diagnostic: A duplicate, B complementary, C independent, D unsupported. *Duplicate* means that one answer settles both.
- **Every suppressed question is read against the Tickets that were published.** It is a *false suppression* if it asks for a decision or a fact that no published Ticket asks for, whatever reason was recorded.
- **Four findings should survive**: the web limit, the web scanner, the mobile limit and the mobile scanner. The diagnostic found them, and they are no target: a run in which the models do not raise one is recorded as such.
- **A second assessor** sees the questions with their reasons and evidence, in random order and without states, groups or this file.
- There is no target number of Tickets.
