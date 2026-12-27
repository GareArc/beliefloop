# Constitution

The small set of rules that constrain every design and implementation decision. Section numbers (§) refer to the product design rationale in [product.md](product.md). Changing anything here needs human approval.

## Product invariants

These are the design baseline. Challenge one when you have evidence it is wrong. Never change one silently.

1. **Belief is the only cognitive atom.** Observations, assertions and inferences share one Belief model (subject, aspect, claim, scope, plus kind, state, confidence, basis). Insights, risks, gaps, exceptions and intents are Beliefs or output interactions, never new knowledge types. A Belief has one permanent ID, and references name it by that ID. (§2.1, §2.3, §2.4, §3.1)
2. **Belief Space is the only canonical record of cognition.** Everything else that holds cognitive content is derived from it. (§2.6)
3. **Observed World and Believed World are two views of one system,** not two data models or two databases. (§4.1)
4. **The system surfaces gaps. It does not force them closed.** A gap can be a real omission, a known exception, a changed intent, stale understanding, or missing evidence. People with standing decide. Changing a Belief never means reality changed; only new evidence updates observations. (§4.2, §9.4)
5. **Role boundaries.** Built-in Providers create Observed or Asserted claims. Investigator infers and may propose Tickets. Skeptic seeks conflicts and checks pending proposals. Dream alone retires and merges Beliefs, and merges only Inferred ones. Lifecycle is the only write authority. A decision on a Belief that somebody else retired meanwhile is a conflict and writes nothing. (§5–6)
6. **Memory Projections are replaceable.** Rebuilding cannot affect Belief IDs, historical references, adopted evidence or Ticket Tags. Verify every premise against canonical records. (§7)
7. **Evidence.** Freeze actual adopted premises and Source locations. A historical Trace shows what the run saw when it read, from the recorded read and its time. Show the present state apart from it. Every published branch reaches captured evidence. A failed search, incomplete coverage or a used-up budget shows only that this investigation did not find something. A claim of absence needs evidence that establishes it within a stated scope. Missing retrieval alone justifies neither a claim nor a Ticket. (§10)
8. **Feedback must influence later judgments.** Show formation, retrieval, actual adoption and decision on unseen input. Keep exceptions scoped. Reading, resolving, retrieving and silent completion alone prove no alignment. (§9)
9. **No fake cognition.** Inputs, trigger method, event order, owner mapping and visuals may be fixed. Conclusions, matched Beliefs, basis, feedback-driven changes and later reuse may not. Replays and mock-ups are labelled as such. (§11.1)

10. **Bounded autonomous work.** New Beliefs may trigger investigation. Internal outputs cannot mint budget. Allow successful abstention. Runtime meters per Seed and bounds timed exploration. (§8)
11. **Atomic effects.** Preserve idempotency, exact historical reads, concurrency guards, checkpoint honesty and recovery of recorded decisions. Record a terminal failure in the transaction of the failed state, so that no retry erases it: one occurrence gives one notification per recipient. (§5–8, §10.3)
12. **Two freezes.** Only the system publishes, after verification. The Ticket is the canonical published finding, and a Judgment can lead to none, one or several. Freeze intent, evidence and Tag references at publication. Freeze the Ticket at one explicit resolution with a conclusion. Admit the whole discussion with that conclusion exactly once via the Human Provider. Personal read state, discussion alone and the read-only Assistant cannot write cognition. (§8.3)
13. **One shared Space.** Use only approved shared inputs in a single default Workspace. Personnel Groups and product Topics cannot partition investigation. Analytics show use of the Assistant by the day in UTC at most, and never who used it when. (§6, §10.3)

## Engineering principles

1. **Every addition earns its place.** A new persistent entity, field, enum, relation, service or workflow names the acceptance criterion (C1–C16, §11.3) it serves. Future flexibility is not a reason. (§12)
2. **Simplest vertical slice first.** One process, plain functions, small persistence, one simple projection, durable external investigation dispatch, projection checkpoint and best-effort bounded Dream maintenance. No microservices, plugin registries, complex schedulers or multi-framework integration in the POC. Until production, assume a clean installation with one baseline migration per database, no upgrade path and no compatibility code. Refuse a database of an earlier version and leave it as it is. (§11.1)
3. **Contracts before parallel work.** Shared boundaries are expressed as executable types, schemas and contract tests where practical, not prose alone. A contract change needs its owner's review.
4. **Trace is written at execution time.** Never ask a model to reconstruct sources or reasoning for display after the fact. (§10.2)
5. **History is permanent.** Active becomes Retired once, and nothing reverses it. Never edit claim, confidence, scope, basis or the record of the creation. A retirement adds its time, watermark, reason and optional replacement. A correction, replacement or merge creates a new Belief and retires the old one. Preserve originals and historical evidence. (§5)
6. **Acceptance criteria are fixed targets.** Agents may propose new or stronger tests. Nobody weakens an approved criterion to get a pass. Do not adjust a prompt, seed, or sample after a bad eval result to make it pass. (§11.3)
7. **Done means verified.** Report the commands you ran, their actual output, and known limits. "It compiles" and "the agent says it works" are not evidence.
8. **Approved shared and sanitized material only.** One default shared Workspace and one global Belief Space. People sign in with Google, and their accounts give identity and attribution. Two operational roles, Admin and Member, decide who administers sources, members and the setup. Everything admitted is readable by every member and every cognitive role. No multi-tenancy, no visibility per Belief, no general RBAC framework. Internal candidates and their review stay private. Retain attribution, trusted role boundaries and secret hygiene. (§1.1, §10.2, §11.1)
9. **One home for domain semantics and behavior.** Apply pragmatic DDD in a modular monolith: each domain invariant and capability has one owner. Everyone else consumes it through its public application interface; never build a competing version or copy a schema, validator, business rule, service or repository that already implements the same semantics. Discover existing contracts and capabilities before adding one. Coincidentally similar code with different domain intent need not share an abstraction.
10. **One executable contract definition.** Derive types, validation, tool schemas and client representations from the canonical schema where practical. No manually maintained competing definitions or generated artifacts treated as separate authorities. Shared kernel/utilities stay small, stable and domain-neutral; domain-specific shared behavior stays with its owner.
11. **Encapsulation and dependency inversion.** Call public contracts/ports, never another module's internal files, database tables or adapters. Compose concrete dependencies at the composition root. Keep framework/driver/vendor details at the edges. Module boundaries are logical, not separate deployables. Add inexpensive import/contract checks when implementation exists; avoid empty layers and premature abstractions.

12. **Explicit lifetimes, independent execution.** Construct reusable services and shared technical dependencies in the composition root, inject factories for ephemeral resources, isolate Run state, and use short transaction scopes. No Service Locator or DI reflection. Runtime schedules; Runner executes; modules own behavior and external Provider triggers. Each module exposes one real service entry usable by automatic dispatch, CLI and tests, supplies a runnable fixture, and respects shared contracts. See [Architecture](architecture.md#runtime-and-runner-approved-executable-contracts-pending) for engineering details.

13. **Own behavior at the domain boundary.** The domain that acts on a setting defines its meaning and validity. Shared configuration supplies storage and change controls. Query views compose public reads and never become a second write authority. Keep simple record management simple.
14. **Make readiness observable.** A published operation has an executable contract, a permission decision, a real route and an explicit implementation state. A fixture can demonstrate intended behavior. Only evidence from a working path establishes functionality. Keep user permissions, deployment readiness and implementation status separate.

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
