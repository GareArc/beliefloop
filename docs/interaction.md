# Finding, feedback and topic contracts

Target behavior for the reference POC. [Product §8](product.md) and the [constitution](constitution.md) govern intent. [Architecture](architecture.md#human-interaction) describes the implementation. Names here describe behavior without prescribing new tables or endpoints.

## One finding, two freezes

A Ticket is the canonical record of a published finding. The system creates it after the final review, and there is no other record of a review. Only an Investigator or Skeptic can propose one. A Judgment can lead to no, one or several Tickets. The ordinary feed and the priority inbox share the same ID. A personal read receipt changes neither the finding nor cognition. One default Workspace presents one global Belief Space to everybody who signs in with an account of the organization. An Admin also administers sources, members and the setup. A role hides no finding, evidence or knowledge, and nobody writes a Ticket or a Belief by hand. Optional Groups organize people only. Changing membership cannot change search, discovery, tag assignment, routing or Dream.

| Point | What becomes durable | What can still change |
|---|---|---|
| Judgment recorded | Operation, Seed result, output position, original role, reason and adopted evidence | No public Ticket yet. Recover the recorded handoff without rerunning the proposer. |
| Candidate | Runtime tracks a configurable quiet window per candidate, exact dependencies and the initial Tag proposals | Reassess invalidated premises. A changed candidate gets a fresh window. Suppressed proposals never count toward Tags. |
| Published | Freeze question, reason, proposer, evidence, final Tag IDs, delivery and publication time | Attributed discussion, mentions, Belief citations and personal read state. Show present retirement information separately from the evidence as it was read. |
| Resolved | Freeze resolution time, resolver, explicit conclusion, complete ordered discussion and references | Read-only. Processing status and later uses are separate records. No editing, reopening, new comments or second confirmation. |

At expiry Skeptic reads current evidence, including possible counterevidence outside the original dependencies. Record its disposition separately from the proposing Judgment. A PR can fix an omission even while both earlier premises remain true. Block publication on missing evidence or an incomplete check. Final review returns a disposition to Runtime and cannot generate another review of itself. Preserve the original author even if the reviewer differs. Use the original operation and output position as the retry key. Serialize final publication against retirement of adopted premises, with a recheck on conflict. No promise of future validity.

Resolution needs a conclusion and ends discussion. The whole discussion is admitted with it exactly once, and discussion alone creates no cognitive input. Resolution says nothing about whether a code fix shipped. One atomic close captures the snapshot and durable handoff. Concurrent comments are included before the cutoff or rejected. Retry the same submission ID and snapshot after interruption. Only the confirmed conclusion authorizes scoped assertions. Other turns provide context. Preserve what was said even when extraction yields zero Beliefs. Surface pending, admitted with links, empty, and failed with retry. Empty and failure never reopen a Ticket. A new PR, document or separately authorized human input can later correct the rule. Read-only questions never submit feedback. A comment alone cannot establish a confirmed historical fact in a later inference. Preserve attribution and uncertainty unless the conclusion or independent evidence confirms it. Never automatically close related Tickets.

## Topics belong to Tickets

A Topic is a reusable Tag with a stable ID and description. It is independent of Memory clusters. The proposing role discovers bounded search and detail tools for Active and Candidate entries. It may select zero or more or suggest a new concept. No full catalog in a prompt. Lifecycle owns validation, ID assignment, normalized reuse and promotion. A proposal has no authority to activate a Tag.

1. Resolve bounded suggestions against pending and active entries. Normalize whitespace and case deterministically and serialize equal keys. Keep ambiguous names separate. Zero Tags is valid.
2. At publication bind the final IDs once. Count unique published Ticket IDs per Tag, including resolved Tickets. Replayed operations, repeated proposals, and multiple premises add no extra votes. A candidate without a published supporter has zero votes.
3. Promote the same ID at a configurable threshold of distinct published Tickets (default two). When B follows A, both become visible without rewriting A. Public counts and pins use active Topics. Empty states are valid. Defer semantic consolidation, retirement and backfill.
4. Pin stable IDs per person. Count distinct Tickets and unread priority findings. Compute related cognition from the union of adopted evidence paths, deduplicated by exact identity. Keep historical premises accessible, separate archived counts. A Belief that never supported a Ticket can still be found in Memory. No intrinsic Belief tags, inheritance, Distiller or second classification pass.

**Workbench.** Poll HTTP. Display difference and open question separately from priority. Show the frozen conclusion, resolver, timestamp and processing state instead of a composer after close. Only actual dated events belong in activity. An older conflict link does not assert a current conflict. See the [integration plan](mvp-sprint.md).

## Product reads and acceptance examples

| Surface | Owner and test |
|---|---|
| Findings and reminders | M6 lists ordinary and priority items. Read one as Alice, Bob still sees unread. Candidates never leak into search, feeds or counts. |
| Analysis | Resolve the exact Seed and output within a Judgment. Show trigger, question, rationale, optional limitations and adopted edges recursively through every branch to captured Source fragments. Identify proposer and review run separately. Shared parents may repeat across branches. Missing links must be reported, never invented. |
| Execution details | M8 separates hits, actual reads and adoption when attributable. Show unknown when a shared batch prevents attribution. Never invent per-hit motives. Report observed checkpoints, model/provider and actual calls, cache and unknown usage. No mandatory three-stage pipeline. |
| Human feedback | A confirmed SSO rule creates an assertion. A later OIDC check actually cites it with the new observation. Link the originating Ticket to that result through admission and adopted Basis. Search hits alone never earn a reuse badge. |
| No result | Covered with no outputs may record an explicit aligned assessment with evidence. A plain empty result, failed read or incomplete investigation never earns an aligned badge. A mixed result may publish two differently classified Tickets without recording a separate successful check. |
| Insufficient evidence | A claimed difference between limits 500 and 100 needs sources for both values. An unknown explanation can justify a question about a demonstrated difference. Missing retrieval alone cannot. |
| Knowledge and activity | Show scope, confidence, creation, retirement and optional replacements. Derive activity from actual sync, decisions, admissions and maintenance. Global search covers Tickets, checks, Beliefs and Topics. Preserve historical links after index rebuild. |
| Sources | Show built-in switches, authorized repository, sync progress, history, document preview and version history. Distinguish merged from deployed. Hiding a source from future collection preserves its cited bytes. |
| Setup and status | The workspace is set up once, by an Admin, and the completion records only that this was done. Recommend a document with the team's rules first, because later findings are compared with it. It can be skipped and added at any time. Each person is welcomed once, independently of that. Say whether a source is missing, disabled, refused, waiting, failed, or read without a result, and tell a repository with single failed pull requests from one that cannot be read. An empty Inbox is never shown as proof that all is well. That a question waits for its review stays private. |

The POC excludes manual Ticket creation, direct human Belief edits, automatic engineering fix tracking, external Provider installation, multi-workspace permissions and retroactive classification. Rich file adapters, an assistant that guides through the setup and standalone read-only chat can follow the basic loop.

## Product views and personal state

The [administration target](product.md#103-product-administration) adds independent personal and shared views. Reading a notification changes only that user's inbox. Reading a Ticket, pinning a Topic or saving a filter has no cognitive effect. Groups organize people. They confer no access and never reroute a Ticket. Assistant answers may cite accessible Tickets, Beliefs and Sources. A conversation cannot submit feedback or change knowledge.

A finding can show its proposer, time, evidence, Topic and feedback processing state. Keep a frozen resolution visible while its ingestion is pending or failed. A trace includes each relevant branch down to exact source evidence, even for retired bases. Share node IDs without dropping edges. Never imply complete coverage when a reference is unavailable or a result is truncated. Keep private candidate review out of public queries.
