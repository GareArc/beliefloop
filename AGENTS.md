# BeliefLoop: agent guide

BeliefLoop is an organizational cognition system. It turns authorized sources (PRs, code, docs, human feedback) into traceable Beliefs, finds meaningful gaps between what is observed and what the organization believes, asks the right people, and reuses their feedback in later judgments. This repository is an internal Hackfest proof of concept with a window of under 20 days.

**Target v0.6** · TypeScript + Bun modular monolith. Read [interaction invariants](docs/interaction.md) and [migration boundary](docs/architecture.md#target-and-implementation). M1–M8 with the Skeptic and built-in sources are implemented and bound in a normal start. So are the [HTTP operations](docs/api.md). The user interface is pending.

Start implementation from the [Minimal ARD](docs/architecture.md#minimal-ard). Reuse owner services and shared infrastructure. Enforce role-write constraints, budget limits, exact reference and Seed coverage checks in code, even when a Harness also describes them. One shared Belief Space and one Workspace for everybody who signs in, no tenancy. Two roles, Admin and Member, decide who administers sources and members, and nothing hides knowledge. Use approved shared material only.

## POC engineering priorities

- Start with the smallest working path from a real signal to a grounded question, confirmed human feedback and a later judgment that uses it. Protect evidence links, exact revisions, role boundaries, idempotent recovery and the agreed acceptance criteria.
- Keep roles replaceable through existing ports. Before adding a field, service or coordination mechanism, identify the concrete failure it prevents in that path. Prefer a local fix and a focused regression test.
- **Deterministic construction.** Let code derive identifiers, locators, exact excerpts and fixed metadata from inputs and validated selections wherever possible. Use models for interpretation, selection, inference and judgment. Verify that references resolve and distinguish that check from whether the evidence supports the claim.
- **End-to-end first, evidence-driven optimization.** Get the complete feedback loop running before tuning individual modules. Use end-to-end evaluations and traces to identify which failures most affect the outcome. Optimize those first and compare against the same baseline. Fix correctness, contract and integration blockers as they arise.
- Keep model calls bounded and usage visible by model, including unknown token counts. Respect hard call caps and treat token limits as soft. Document accepted edge cases such as concurrent manual starts with different settings instead of building production infrastructure for them.
- Follow the [48-hour plan](docs/mvp-sprint.md). Build in parallel, integrate once against a common baseline. P0 blocks delivery (loss, false evidence, unsafe writes, broken loop). Fix P1 severe UX failures locally. Log P2 isolated quality misses and P3 future work in #69. Keep gates evidence-based.
- Zero outputs are valid. Absence of a search hit proves neither absence nor alignment. Tag and read state never drive cognition.
- Enforce identity, evidence, recovery and execution limits in code. Evaluate semantic quality with traces. The Coordinator decides routine defaults, adapters and Harness changes inside the approved scope. Escalate protected changes below. Skeptic reviews single candidates. Keep built-in Providers, one Workspace and one Space. Defer Distiller.

## Product API work

For [API readiness](https://github.com/GareArc/beliefloop/issues/92), use [product administration](docs/product.md#103-product-administration), the [domain map](docs/architecture.md#product-boundaries) and [client rules](docs/frontend-handoff.md#operation-readiness). The earlier sprint remains the cognitive baseline. The Coordinator chooses implementation sequencing.

- Map each user action to its owning use case, permission, operation ID and acceptance evidence. Extend working operations in place. No screen-specific copies of domain rules.
- Keep HTTP thin. Bind a real handler or an explicit planned result at the composition root. Even pending operations must enforce admission, validate inputs and have tested fixture successes and live errors. Do not scaffold unused repositories or entities.
- Change executable contracts first with owner review. Run `bun run docs:api`, check generated artifacts and test the consumer. Report separately what ran live, with simulated dependencies, in fixtures or remained blocked.

## Governing documents

Read only what the task needs, in this order.

| Document | What it holds | Who may change it |
|---|---|---|
| [docs/product.md](docs/product.md) | Product v0.6 and C1–C16. [Interaction](docs/interaction.md) describes product behavior. | Human approval |
| [docs/constitution.md](docs/constitution.md) | Product invariants, engineering principles, change and decision policy. | Human approval |
| [CONTEXT.md](CONTEXT.md) | Domain vocabulary. Use these terms exactly. | Any PR, reviewed |
| [docs/architecture.md](docs/architecture.md) | Implemented vs proposed architecture, dependency rules, open decisions. | Any PR, reviewed |
| [docs/modules.md](docs/modules.md) | M1–M8 responsibilities, parallel fixtures and module acceptance mapped to C1–C16. | Any PR, reviewed |
| [contracts/](contracts/index.ts) | Executable shared contracts: the only definition of every shared shape and port. | Contract owner review |
| `docs/decisions/` (created when first needed) | Active architectural decisions. | Human approval |

Design map for quick lookup: §1 motivation, decision origins and the five-step test, §2 Belief model, §3 inference, §4 dual loop and feedback, §5 lifecycle, §6 roles, §7 projections and Cognitive Interface, §8 batch, investigation, Ticket publication, resolution, feedback and Dream, §9 demo scenarios, §10 trace and UI, §11 POC scope and acceptance, §12 agent context and later implementation specs.

If you are new here, you should be able to answer the five questions in product design §12 before designing anything.

## Session roles

Choose an optional working mode when useful: Product Partner, Principal Engineer, Implementation Engineer, Verification Engineer, or Integration Lead. See [docs/roles.md](docs/roles.md) for responsibilities, boundaries and expected outputs. These are collaboration roles, not product runtime roles. All use the same governing documents; no independent role memory or mandatory session allocation is required. The role does not grant approval authority.

## Workflow

Discover context → clarify objective → define scope and acceptance → design the minimal implementation → implement, verify, refine → review → merge and maintain context.

Before adding a schema, service or utility, inspect the existing contracts and capability owners. Reuse public module interfaces; follow [engineering principles](docs/constitution.md#engineering-principles). Do not preemptively scaffold abstractions.

Skills in [.agents/skills/](.agents/skills/) cover each stage. Codex reads that folder directly. Claude Code reads it through the `.claude/skills` symlink.

| Skill | Use it to |
|---|---|
| [onboard](.agents/skills/onboard/SKILL.md) | When a teammate simply names their assignment (e.g. “我负责 Investigator” or “I own Dream”), use this skill to explain the module and propose a first deliverable in chat. Follow specific task requests directly. |
| [specify](.agents/skills/specify/SKILL.md) | Turn a request into a scoped task with acceptance criteria. Challenge assumptions. |
| [implement](.agents/skills/implement/SKILL.md) | Build an approved task and prove it works. |
| [review](.agents/skills/review/SKILL.md) | Check a change against intent, invariants, contracts and acceptance. |
| [context-review](.agents/skills/context-review/SKILL.md) | Find obsolete, duplicated, contradictory or missing guidance. |
| [handoff](.agents/skills/handoff/SKILL.md) | Pass working context to another agent or session. |

## Build, test, verify

Needs Bun (version in `package.json`), Docker and Python 3. Run `bun install` first. No command needs model credentials.

| Command | What it does |
|---|---|
| `docker compose up --build --wait` | Starts PostgreSQL and the app, which creates and migrates its Core and Memory databases. Returns once `http://127.0.0.1:3000/readyz` reports both databases and the sign-in settings ready. Needs the Google settings in `.env`, see [deployment](docs/deployment.md). |
| `bun run start` | Runs the app from source. Copy `.env.example` to `.env` (`DATABASE_URL` for Core, required `MEMORY_DATABASE_URL` for Memory, the Google settings for the sign-in; other commands need no sign-in) and start `docker compose up -d --wait db` first. With a key it does paid work on its own: `BACKGROUND_WORK=reduced` or `off` [limits it](docs/paid-work.md). |
| `bun run start drain` / `maintain` | Dispatches what waits, works until no task is pending, and exits with 0, or with 1 after a failure or without a model key. It waits for no quiet window. `maintain` makes one bounded, paid pass of Dream: guidance that waits, then a random sample. |
| `bun run start sources <command>` | Configures and runs the intake of merged GitHub pull requests and documents. Without a command it lists them all. `sync`, `backfill`, `upload`, `update`, `retry` and `drain` can make paid calls. Private repositories need `GITHUB_TOKEN`. |
| `bun run dev:web` / `dev:fixtures` / `docs:api` | The React/Vite workbench on `127.0.0.1:5173`, which proxies `/readyz` and `/api` to `127.0.0.1:3000`. The invented examples of the [HTTP contract](contracts/http/index.ts) on that port, without a database. Regenerates [docs/api.md](docs/api.md) and the [OpenAPI document and TypeScript types](openapi/README.md) from the contract, as a commit hook also does. `test:web` checks the client in Chromium, on the fixtures or with `--url` on a running server, and needs Playwright on the machine. See [docs/frontend-handoff.md](docs/frontend-handoff.md). |
| `bun run start investigate --task <id> --seed <belief>@<revision>` | Makes one attempt at explicit seeds. The same ID continues the same task. |
| `bun run ingest <text\|pull-request\|teach> …` | Admits one authorized signal through its Provider with the real generation model. Needs `DATABASE_URL` and its key. See [scripts/ingestion.ts](scripts/ingestion.ts). |
| `bun run eval:ingestion` / `eval:provider-dify [--set complete]` | Paid real-model evaluations of the Providers: over the sanitized scenario, on a database of its own, and on pinned public pull request excerpts, or with `--set complete` on whole diffs checked against their changed-file inventory, at most 4 calls per sample. Both exit with 2 without the key. |
| `bun run investigate:demo [--fix] [--empty]` / `simulate:dispatch` | The first runs the development scenario with real models and services from its sources to Tickets, an answer and its reuse. It makes over 100 paid calls and exits with 2 without the key. The second shows dispatch with a simulated Investigator. Both use a database of their own and need `docker compose up -d --wait db`. For the demo over HTTP, `demo:start` (paid) or `demo:replay` (no key), see [evals/demo](evals/demo/README.md). |
| `bun run check` | Typecheck, unit and contract tests, import boundaries, build and document checks. Needs no database. |
| `bun run test:integration` | Starts the database and runs the integration tests, each on its own empty database. |
| `bun run db:generate --name <name>` | Writes the next Core migration to `drizzle/` from the schema files; `db:generate:memory` writes Memory migrations to `drizzle-memory/`. Needs no database. |
| `bun run start sync` / `rebuild-memory` / `search --text <query>` | Brings the M3 projection up to the Commit Log, rebuilds it in the Memory database from Core alone, or prints one search as the projection stands. |
| `bun run eval:retrieval` / `eval:joint <step> --out <dir>` / `score:joint` | The first runs the retrieval cases with the configured embedding profile and prints ranks, references and misses. The others record Ingestion, Lifecycle and Memory on one frozen corpus and score it. Start with `replay`; `freeze` and `feedback` are paid. All need `docker compose up -d --wait db`. Read [evals/joint](evals/joint/README.md) first: Gate 3 reserves some captures. |
| `bun run eval:investigator run --out <dir>` / `score` / `selftest`, `bun run eval:investigator:live --out <file>` | Runs the Investigator on frozen cognition and scores it from Trace against evaluator-only labels. `run` and `freeze` are paid; `selftest` and `--investigator stub:<name>` need no key. `:live` is paid, replays nothing and judges nothing: it runs the whole path once, from extraction to a recording Review Desk. See [evals/investigator](evals/investigator/README.md). `bun run eval:gate3` runs the counterfactual group through the whole product; read [evals/gate3](evals/gate3/README.md) first, because its locked group runs once. |
| `bun run eval:skeptic run --out <dir>` / `eval:dream run --out <dir>` / `score` | The first compares publication with and without the Skeptic, about 100 paid calls per repetition; `eval:skeptic:repeats` puts prepared questions, some of which repeat others, through final review and publication. The second lets Dream check one Belief per development case, one or two paid calls each. `score` is free. See [evals/skeptic](evals/skeptic/README.md) and [evals/dream](evals/dream/README.md). |
| `bun run smoke:compose` / `accept:foundation [--from <image>]` | The first builds the stack in a separate Compose project and checks readiness, missing sign-in settings, database loss and clean shutdown. The second [walks through](tests/acceptance/run.ts) sign-in, sources, a finding, its resolution, a restart and changed sign-in settings in the real image, with a simulated Google, GitHub and model. With `--from`, an earlier image writes the data and this version upgrades it. |
| `bun run smoke:embedding` / `smoke:generation` | The first loads the local CPU embedding model and downloads its weights on first use. The second makes two paid calls to the default profile in `models.yaml` and exits with 2 without its key. |

Each new module adds its own entry and an independently runnable acceptance fixture; see [Architecture](docs/architecture.md#independent-execution).

Verification has four levels: unit tests, contract tests, cognitive evals, integration scenarios. A task is done when its acceptance criteria pass with evidence you actually ran, not when the code compiles.

## Needs human approval first

- Changing product intent, an invariant, or an acceptance criterion.
- Changing a shared contract (its owner reviews it).
- Adding a persistent domain entity, field, enum, relation, service, or workflow. Name the acceptance criterion it serves (product design §12).
- Adding a runtime service, datastore, or infrastructure component.
- Adding real internal material (code, docs, people, data) as fixtures. The POC uses authorized, sanitized samples.
- Pushing to `main`, force-pushing, deleting branches, or posting anything outside this repo.

## Where context lives

- **Active context:** the governing documents above and the code. Keep them short and current.
- **Working context:** GitHub issues and pull requests. Do not commit plans, task specs, or handoff notes.
- **Historical context:** git history, closed issues, merged PRs. Do not load by default.

Do not assume another agent or person has seen your conversation. Everything durable goes into the repo or a GitHub issue or PR.

## When information conflicts

- Product design says what is intended; approved task specs and executable contracts define implementation requirements. Code says what actually happens. When they disagree, investigate and raise it. Do not quietly change either side.
- `docs/product.md` and `docs/constitution.md` win over every other document. If those two disagree, stop and ask.
- A failing acceptance test never authorizes weakening the criterion.
- If you disagree with a decision or instruction, say what is wrong, the evidence, the consequence, and what you recommend.

## Keeping context current

For every meaningful change, check whether it affects product intent, terminology, architecture, shared contracts, engineering constraints, or acceptance criteria. Update only what it affects, in the same PR. If nothing durable changed, write nothing. The PR template asks this.

Repeated agent mistakes are a signal that the repo is missing a constraint, test, or explanation. Fix the repo, not just the instance.

## Branches

One branch or worktree per task. Merge through a PR. Before merging, rebase onto the latest `main` and rerun the checks against current contracts.
