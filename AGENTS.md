# BeliefLoop agent guide

BeliefLoop turns authorized sources into traceable Beliefs, raises evidence-backed gaps and reuses human feedback in later judgments. This Hackfest POC is a modular monolith in TypeScript: `backend/` on Bun, `web/` on Node and pnpm, both on the shared `contracts/`.

## Working rules

- Start with the [Minimal ARD](docs/architecture.md#minimal-ard) and [what is implemented](docs/architecture.md#target-and-implementation). Reuse public ports and owner services. No speculative abstractions.
- One Workspace and shared Belief Space. Admin and Member govern administration. Use only approved shared material. Keep Providers built in, Skeptic focused on individual candidates and Distiller deferred.
- A Belief has one permanent ID and immutable content. Active becomes Retired once and finally. A correction, replacement or merge creates a new Belief and retires the old one. References name the ID. Only Lifecycle writes, and only Dream retires or merges. A retired target is a conflict that writes nothing.
- A trace shows what the run read, from the recorded read. Show the present state separately. The Ticket is the canonical published finding, and there is no Review entity. Only a resolution admits a discussion, exactly once.
- Record a terminal failure in the transaction of the failed state. The Assistant is read-only. Analytics tell its use by the UTC day at most.
- Product features read cognitive data. They add no meaning, state, transition or write to the cognitive loops, which must run without them. Read [how](docs/architecture.md#independence-of-the-cognitive-loops) before you add one.
- Enforce identity, role writes, exact references, Seed coverage, recovery and budgets in code. Derive IDs, locators, excerpts and fixed metadata deterministically. Evaluate evidence support separately from reference validity.
- Deliver the smallest end-to-end path first. Use traces and the same baseline to justify tuning. Zero outputs are valid. Missing search hits prove neither absence nor alignment. Tags and read state never drive cognition.
- Keep hard call caps, soft token limits and per-model usage including unknowns. Document POC tradeoffs. The Coordinator owns sequencing and routine Harness and adapter decisions within scope.
- Follow the [MVP baseline](docs/mvp-sprint.md). Block loss, unsafe writes, false evidence and broken loops. Fix severe UX locally. Track isolated quality misses and future work in #69.
- **Pre-production.** Assume a clean installation. Breaking changes are fine. Build no upgrade path, data migration, backward compatibility or support for obsolete schemas, credentials or configuration formats. Each database has one baseline migration. Until production, change the schema and add a normal migration on top of the baseline. A database of another version is refused with a clear message and never changed or deleted. Keep the persistence of the current version, restart recovery and fresh installation working.

## Product API work

For [API readiness](https://github.com/GareArc/beliefloop/issues/92), use [product administration](docs/product.md#103-product-administration), the [domain map](docs/architecture.md#product-boundaries) and [client rules](docs/frontend-handoff.md#operation-readiness). The earlier sprint remains the cognitive baseline. The Coordinator chooses implementation sequencing.

- Map each user action to its owning use case, permission, operation ID and acceptance evidence. Extend working operations in place. No screen-specific copies of domain rules.
- Keep HTTP thin. Bind a real handler or an explicit planned result at the composition root. Even pending operations must enforce admission, validate inputs and have tested fixture successes and live errors. Do not scaffold unused repositories or entities.
- Change executable contracts first with owner review. Run `bun run docs:api` in `backend/`, check generated artifacts and test the consumer. Report separately what ran live, with simulated dependencies, in fixtures or remained blocked.

## Governing documents

| Document | What it holds | Who may change it |
|---|---|---|
| [docs/product.md](docs/product.md) | Product v0.6 and C1–C16. [Interaction](docs/interaction.md) describes product behavior. | Human approval |
| [docs/constitution.md](docs/constitution.md) | Product invariants, engineering principles, change and decision policy. | Human approval |
| [CONTEXT.md](CONTEXT.md) | Domain vocabulary. Use these terms exactly. | Any PR, reviewed |
| [docs/architecture.md](docs/architecture.md) | Implemented vs proposed architecture, dependency rules, open decisions. | Any PR, reviewed |
| [docs/modules.md](docs/modules.md) | M1–M8 responsibilities, parallel fixtures and module acceptance mapped to C1–C16. | Any PR, reviewed |
| [contracts/](contracts/index.ts) | Executable shared contracts: the only definition of every shared shape and port. | Contract owner review |
| `docs/decisions/` (created when first needed) | Active architectural decisions. | Human approval |

New contributors should answer the five questions in product §12. Optional [session roles](docs/roles.md) grant no approval authority.

## Workflow

Agree on scope and checkable acceptance before implementation. Use [.agents/skills/](.agents/skills/) directly or via the Claude Code symlink.

| Skill | Use it to |
|---|---|
| [onboard](.agents/skills/onboard/SKILL.md) | When a teammate simply names their assignment (e.g. “我负责 Investigator” or “I own Dream”), use this skill to explain the module and propose a first deliverable in chat. Follow specific task requests directly. |
| [specify](.agents/skills/specify/SKILL.md) | Turn a request into a scoped task with acceptance criteria. Challenge assumptions. |
| [implement](.agents/skills/implement/SKILL.md) | Build an approved task and prove it works. |
| [review](.agents/skills/review/SKILL.md) | Check a change against intent, invariants, contracts and acceptance. |
| [context-review](.agents/skills/context-review/SKILL.md) | Find obsolete, duplicated, contradictory or missing guidance. |
| [handoff](.agents/skills/handoff/SKILL.md) | Pass working context to another agent or session. |

## Build and verify

[Development](docs/development.md) has the versions, commands and database workflow of each project. **There is no root package:** run `bun …` in `backend/` and `pnpm …` in `web/`, and never import one from the other. A task in one project needs no tool of the other.

- [Deployment](docs/deployment.md) · Configure .env and Google sign-in, then `docker compose up --build --wait`. For source runs start `docker compose up -d --wait db` before `bun run start` in `backend/`.
- [Model platform](docs/model-platform.md) · Which model a role gets, and how to add a provider. Vendor code stays in `backend/src/infrastructure/models/providers/`.
- [Paid work](docs/paid-work.md) · With credentials, startup, ingestion, maintenance, demos and live evals may spend money. Background limits do not stop all paid calls. Prefer [demo replay](backend/evals/demo/README.md) for development.
- [Frontend](docs/frontend-handoff.md) · Run `bun run dev:fixtures` in `backend/` and `pnpm dev` in `web/`. Check with `pnpm check`. Generate [OpenAPI and the SDK](openapi/README.md) from [HTTP contracts](contracts/http/index.ts).
- In `backend/`, run `bun run check` without a database, then `bun run test:integration` for database paths. CI [runs what a change can break](docs/development.md#what-runs-on-a-pull-request): a test that starts a program or reads source files has to say so. Tests use `compose.test.yaml` and never the data of a deployment in `volumes/`. At the root, run `python3 scripts/check_docs.py` and `python3 scripts/check_boundaries.py`, and `scripts/smoke-compose.sh` and `bun tests/acceptance/run.ts` for deployment changes.
- Generate Core and Memory migrations separately with `bun run db:generate --name <name>` and `bun run db:generate:memory --name <name>`. The schema in `backend/db/` is the source. Never edit a merged migration.
- Use [joint](backend/evals/joint/README.md), [Investigator](backend/evals/investigator/README.md) [Skeptic](backend/evals/skeptic/README.md) and [Dream](backend/evals/dream/README.md) development cases. Compare a change with its baseline [offline](backend/evals/offline/README.md), without a key. Respect Gate 3 reserved captures and single-run restrictions.

Each new module adds its own entry and an independently runnable acceptance fixture; see [Architecture](docs/architecture.md#independent-execution).

Verification has four levels: unit tests, contract tests, cognitive evals, integration scenarios. A task is done when its acceptance criteria pass with evidence you actually ran, not when the code compiles.

## Needs human approval first

- Changing product intent, an invariant, or an acceptance criterion.
- Changing a shared contract (its owner reviews it).
- Adding a persistent domain entity, field, enum, relation, service, or workflow. Name the acceptance criterion it serves (product design §12).
- Adding a runtime service, datastore, or infrastructure component.
- Adding real internal material (code, docs, people, data) as fixtures. The POC uses authorized, sanitized samples.
- Pushing to `main`, force-pushing, deleting branches, or posting anything outside this repo.

## Context and conflicts

- **Active context:** the governing documents above and the code. Keep them short and current.
- **Working context:** GitHub issues and pull requests. Do not commit plans, task specs, or handoff notes.
- **Historical context:** git history, closed issues, merged PRs. Do not load by default.
- Make durable decisions discoverable without chat history. Update affected documents in the same PR. Turn repeated mistakes into checks or guidance.
- Product design says what is intended; approved task specs and executable contracts define implementation requirements. Code says what actually happens. When they disagree, investigate and raise it. Do not quietly change either side.
- `docs/product.md` and `docs/constitution.md` win over every other document. If those two disagree, stop and ask.
- A failing acceptance test never authorizes weakening the criterion.
- If you disagree with a decision or instruction, say what is wrong, the evidence, the consequence, and what you recommend.

One branch or worktree per task. Merge through a PR. Before merging, rebase onto the latest `main` and rerun the checks against current contracts.
