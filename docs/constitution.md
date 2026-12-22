# Constitution

The small set of rules that constrain every design and implementation decision. Section numbers (§) refer to the product design rationale in [product.md](product.md). Changing anything here needs human approval.

## Product invariants

These are the design baseline. Challenge one when you have evidence it is wrong. Never change one silently.

1. **Belief is the only cognitive atom.** Observations, assertions and inferences share one Belief model (subject, aspect, claim, scope, plus kind, state, revision, basis). Insights, risks, gaps, exceptions and intents are Beliefs or output interactions, never new knowledge types. (§2.1, §2.3, §3.1)
2. **Belief Space is the only canonical record of cognition.** Everything else that holds cognitive content is derived from it. (§2.6)
3. **Observed World and Believed World are two views of one system,** not two data models or two databases. (§4.1)
4. **The system surfaces gaps. It does not force them closed.** A gap can be a real omission, a known exception, a changed intent, stale understanding, or missing evidence. People with standing decide. Changing a Belief never means reality changed; only new evidence updates observations. (§4.2, §9.4)
5. **Provider (with Interpreter), Investigator and Dream are distinct, replaceable roles.** They share mutation/reference contracts and owner-provided capabilities. Provider creates Observed/Asserted; Investigator creates Inferred and proposes Reviews; Dream alone maintains existing cognition. All canonical writes go through Lifecycle Manager. (§5.2, §6)
6. **Memory Projections are replaceable and rebuildable.** Replacing one must not change any Belief ID, revision, or basis. A projection hit that cannot be mapped to a real Belief revision is not a valid premise. (§7.2)
7. **Every judgment is grounded.** It cites real sources and exact Belief revisions (`B-014@2`), recorded at the time of the run. Historical records keep their original revisions. Explore candidate relationships broadly, but conclude only what the evidence supports. One investigation need not find every relationship. (§2.4, §3.3, §10.2)
8. **Feedback must change later judgments for real.** Learning means persisted Belief changes that a later, unseen run actually retrieves and uses. A read Alert, a finished Conversation, a successful submission, a status colour or a "learning complete" message is not learning. Confirmed exceptions stay scoped and never become global ignore rules. (§4.3, §8.3, §9.5)
9. **No fake cognition.** Inputs, trigger method, event order, owner mapping and visuals may be fixed. Conclusions, matched Beliefs, basis, feedback-driven changes and later reuse may not. Replays and mock-ups are labelled as such. (§11.1)

10. **Admission is cheap; consolidation is asynchronous.** Providers atomically admit raw authorized sources and grounded low-confidence drafts, create only, and need not run an Agent per signal. Dream maintains quality without collapsing concrete scoped claims. Observed/Asserted retain their original semantics and basis, may be retired on supported supersession, and may coexist as duplicates. Only Inferred may be revised or semantically merged. (§2.5, §6.2, §8.4)
11. **All writes are revision-safe; projection freshness is explicit.** Atomic idempotent mutation batches with expected revisions on write targets, exact historical basis refs without latest-premise checks; ordered change events; independent projection checkpoints, bounded waiting then available-state reads; per-Seed validated judgments; bounded tasks and no unconditional recursive self-trigger. (§5.2, §7.2, §8.1)
12. **A Review is a point-in-time finding, neither cognition nor a ticket.** People see it as an Alert, in a searchable feed and sometimes with a notification, traceable to exact revisions and Sources. A later change neither alters nor invalidates it, and read or unread is personal presentation only. Conversation is independent of Alerts and never writes cognition itself: only feedback that a person explicitly confirms enters, through a Provider, as concrete assertions. (§8.3)

## Engineering principles

1. **Every addition earns its place.** A new persistent entity, field, enum, relation, service or workflow names the acceptance criterion (C1–C16, §11.3) it serves. Future flexibility is not a reason. (§12)
2. **Simplest vertical slice first.** One process, plain functions, small persistence, one simple projection, durable external investigation dispatch, projection checkpoint and best-effort bounded Dream maintenance. No microservices, plugin registries, complex schedulers or multi-framework integration in the POC. (§11.1)
3. **Contracts before parallel work.** Shared boundaries are expressed as executable types, schemas and contract tests where practical, not prose alone. A contract change needs its owner's review.
4. **Trace is written at execution time.** Never ask a model to reconstruct sources or reasoning for display after the fact. (§10.2)
5. **History is append-only.** Revisions are never overwritten. Observed/Asserted semantics and basis are immutable; new facts or statements get new identities, and Dream may retire superseded ones. Retire instead of delete; no hard delete in POC. Retired items default out of active search; exact history remains available. (§5.1)
6. **Acceptance criteria are fixed targets.** Agents may propose new or stronger tests. Nobody weakens an approved criterion to get a pass. Do not adjust a prompt, seed, or sample after a bad eval result to make it pass. (§11.3)
7. **Done means verified.** Report the commands you ran, their actual output, and known limits. "It compiles" and "the agent says it works" are not evidence.
8. **Approved shared and sanitized material only.** In the single-Space POC, all admitted material is readable by participants and roles. No tenant/workspace/account/auth/visibility or access-label system. Retain attribution, trusted role boundaries and secret hygiene. (§1.1, §10.2)
9. **One home for domain semantics and behavior.** Apply pragmatic DDD in a modular monolith: each domain invariant and capability has one owner. Everyone else consumes it through its public application interface; never build a competing version or copy a schema, validator, business rule, service or repository that already implements the same semantics. Discover existing contracts and capabilities before adding one. Coincidentally similar code with different domain intent need not share an abstraction.
10. **One executable contract definition.** Derive types, validation, tool schemas and client representations from the canonical schema where practical. No manually maintained competing definitions or generated artifacts treated as separate authorities. Shared kernel/utilities stay small, stable and domain-neutral; domain-specific shared behavior stays with its owner.
11. **Encapsulation and dependency inversion.** Call public contracts/ports, never another module's internal files, database tables or adapters. Compose concrete dependencies at the composition root. Keep framework/driver/vendor details at the edges. Module boundaries are logical, not separate deployables. Add inexpensive import/contract checks when implementation exists; avoid empty layers and premature abstractions.

12. **Explicit lifetimes, independent execution.** Construct reusable services and shared technical dependencies in the composition root, inject factories for ephemeral resources, isolate Run state, and use short transaction scopes. No Service Locator or DI reflection. Runtime schedules; Runner executes; modules own behavior and external Provider triggers. Each module exposes one real service entry usable by automatic dispatch, CLI and tests, supplies a runnable fixture, and respects shared contracts. See [Architecture](architecture.md#runtime-and-runner-approved-executable-contracts-pending) for engineering details.

## How intent and implementation evolve

The product design baseline is a living record of intent and rationale, separate from concrete implementation specs and executable contracts. Engineering findings may change it through this process:

1. Explain the problem and the evidence.
2. Propose a revision.
3. Get human approval if it changes product intent, an invariant, an acceptance criterion, or a shared contract.
4. Update the affected product design, implementation spec/contract, code and tests together.

Never rewrite intent to match what the code happens to do.

## How project knowledge is kept

- **Update in place.** Each fact has one home. When it changes, edit that home and delete what it replaces. Git history keeps the past.
- **Working artifacts are temporary.** Plans, task specs and handoff notes live in issues and PRs and are not committed. Keep one only if it holds information with no better home.
- **Keep the reason beside the decision.** Add a short **Why** only when a capable contributor could reasonably choose a different design and miss a material constraint. Name the constraint, the failure it prevents and the cost we accept. Include a concrete reason to revisit the choice when known. Skip routine implementation details.
- **Check the reason during review.** In the same PR, update or remove a rationale when its decision, constraint or evidence changes. Leave it alone for an equivalent implementation. Link supporting criteria, tests or discussions where useful. Label unverified assumptions. If the original reason is unclear, ask in the PR before attributing it to the team.
- **Decision records are rare.** Use `docs/decisions/` only when reversal would be costly, the reason cannot be read from the code and there was a real trade-off between reasonable options. Search for an existing record first. Keep context, decision, rationale and material consequences there, with a link from the owning section in place of duplicate prose.
- **Checks where possible, review where not.** Deterministic checks run in CI. Semantic consistency needs the context-review skill and human judgment; no tool guarantees it.

