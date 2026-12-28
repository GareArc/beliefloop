<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/wordmark-dark.svg">
    <img alt="BeliefLoop" src="./assets/brand/wordmark.svg" width="280">
  </picture>
</p>

<h3 align="center">Seeing is believing. We check if believing is seeing.</h3>
<p align="center"><strong>让所信，即所见</strong></p>

<p align="center">
  BeliefLoop notices when related products drift apart, asks the people who know why,<br>
  and remembers their answer for next time.
</p>

<br>

## What it is

When one team changes a shared contract, other teams often don't find out until something breaks. BeliefLoop watches changes such as PRs and docs, compares them with what the organization already believes, and asks a question when the two don't match. A person's answer is saved and used in later checks.

**Current implementation.** Bun runs the cognitive core, built-in collection and interpretation, Memory, Investigator, Skeptic, Runtime, Tickets with their discussion and resolution, Topics, Dream, model gateway and Trace, and serves them over [HTTP](docs/api.md). The interface for the [target interaction](docs/interaction.md) still needs implementation. See [delivery gates](https://github.com/GareArc/beliefloop/issues/20).

## Quick start with Docker Compose

You need Docker with Compose v2 and an OAuth client in a Google Workspace. No host Bun install is needed.

1. In the Google Cloud console, create an OAuth client of the type *Web application* with the redirect URI `http://localhost:3000/api/auth/google/callback`. [Step by step](docs/deployment.md#1-register-the-sign-in-at-google).
2. `cp .env.example .env` and fill in a random `SESSION_SECRET` and `SETTINGS_ENCRYPTION_KEY`, the client, your Workspace domain and `BOOTSTRAP_ADMIN_EMAIL`. The first start takes the last four over, and an Admin changes them later without a restart. Leave `DEEPSEEK_API_KEY` unset to avoid paid calls.
3. Start it:

```sh
docker compose up --build --wait
curl -fsS http://127.0.0.1:3000/readyz
```

`ready: true` stands for both databases and the sign-in settings. If one is missing, the server refuses every request, starts no work of its own and names the setting there. Compose builds the app and web client and starts PostgreSQL with pgvector. The app prepares Core and Memory on the same server. Without a model key, extraction and investigation wait.

**Open [the integration harness](http://localhost:3000/harness) and sign in.** The home page (`/`) shows only the project name. The [product screens](docs/frontend-handoff.md) are built separately on the [generated API contract](openapi/README.md). An empty Inbox is expected on a fresh database, and `GET /api/status` says why.

**To work on the code**, see [development](docs/development.md): the frontend needs Node and pnpm, the backend Bun, and neither needs the other.

**A server for your team** needs HTTPS and a domain name: see [deployment](docs/deployment.md), which also covers roles, the setup of the workspace, backup and troubleshooting. Keep the ports of the app and the database on the loopback interface.

Stop with `docker compose down`. The database stays in the folder `volumes/db/data`, and the next start goes on with it. Only deleting the folder deletes the data.

### Try a real change

1. As an Admin, open **Models** at `/settings/models`, add a [provider](docs/model-platform.md#setting-up-a-model), choose a model and start paid work. For private repositories, store a read-only token with `updateGitHubSettings`. `DEEPSEEK_API_KEY` and `GITHUB_TOKEN` in the private `.env` work too: the first start takes each of them over while nothing is stored, and [paid calls](docs/paid-work.md) then start at once, including queued work. Use only material approved for the shared workspace and model.
2. As an Admin, in **Documents**, preview and submit a short team rule marked **team guidance**. Check **Knowledge** for the extracted Beliefs before adding a related change.
3. In **Repositories**, add `owner/name`. Collection starts at registration. Use **Sync now** for new merges or **Backfill** with a recent start date for an existing merged PR.
4. Follow processing in **Activity** and **Analyses**. A change may produce no Ticket. Ordinary candidates wait about ten minutes before final review.
5. In **All findings**, open a Ticket and follow its evidence through Beliefs to the original sources. Discuss it, then resolve it once with a conclusion. Resolution freezes the discussion and submits it as one source. On a later related change, check the new Judgment for a citation to that feedback.

### Explore a populated workspace without a key

With the Compose database running on its default port and [both projects installed](docs/development.md), run each in a terminal of its own:

```sh
cd backend && PORT=3100 bun run demo:replay
cd web && VITE_API_TARGET=http://127.0.0.1:3100 pnpm dev
```

Open [the replay harness](http://localhost:5173/harness) (forward port 5173 instead for SSH). It loads a recorded run into a disposable copy, with simulated members and without a sign-in. New input stays pending. See the [demo guide](backend/evals/demo/README.md) for the live walkthrough.

## How it works

<p align="center">
  <img src="./assets/brand/dual-orbit.svg" alt="Two loops side by side. External signals such as PRs, docs and events feed the Observed World on the left. Candidate beliefs feed the Believed World on the right. A Compare step between them asks a human; their feedback drives learning, and only new evidence updates what is observed." width="820">
</p>

- **Observed World:** what has actually been checked in PRs, code and docs.
- **Believed World:** what the organization understands and intends, stored as small, sourced statements called *Beliefs*.
- When the two don't match, BeliefLoop **asks a person**. What they confirm is saved as new Beliefs, and the next check uses it.

## Architecture

<p align="center">
  <img src="./assets/brand/architecture.svg" width="800" alt="Providers admit sources through Lifecycle into Belief Space. Memory serves investigation and maintenance. Skeptic reviews proposed Tickets. Each confirmed resolution returns as one source.">
</p>

<p align="center"><a href="https://context-radar-lab.naturaltruffle9.chatgpt.site/flow.html">Explore the interactive architecture ↗</a></p>

- **Providers** turn incoming PRs, docs and human feedback into candidate Beliefs. They prepare original snapshots and drafts for all-or-nothing admission via Lifecycle.
- **Lifecycle Manager** is the only part that writes to the **Belief Space**. Every change goes through it.
- **Memory Projections** index the shared Belief Space. Roles use the **Cognitive Interface** to find related claims and inspect their evidence.

### Who looks for gaps?

| Role | Starting point | Result |
|---|---|---|
| [Investigator](docs/architecture.md#investigator) | Independent Seeds, including timed exploration | New inference, grounded Ticket proposal or no finding |
| [Skeptic](docs/architecture.md#skeptic-policy) | Related claims and pending proposals | Primary conflict discovery and final review before publication |
| [Dream](docs/architecture.md#dream-best-effort) | Random coverage, guidance updates and retired premises | Retire superseded claims, preserve history and re-evaluate affected inferences |
| [Distiller](docs/architecture.md#distiller) | A sample of related Beliefs. Optional and read-only. | Cited Briefs for inspection. Using Briefs as Provider context is [experimental](backend/evals/tracer-bullets.md#distiller-pilot) and off by default. |

For example, a new PR adds a field to one account creation path. **Investigator** checks what that change means for another product. Later, with no new PR, **Skeptic** might revisit the shared contract and the other product’s code and ask, “Does another initializer set this field?” A missing line in one snippet leaves that question open.

**Publication.** Runtime records each Judgment before effects. Beliefs are immediately eligible for investigation. Only Ticket candidates wait for stability and a final Skeptic check. Publication locks the evidence and Tag references.

**Feedback.** Discuss a Ticket, then resolve it once with a conclusion. The complete attributed snapshot goes to the Human Provider. Later checks can cite a new scoped assertion. Read status is personal. A read-only query never writes cognition.

See the [48-hour MVP plan](docs/mvp-sprint.md) for parallel ownership, current scope and integration checks.

## Getting started

New to the project? Read these in order.

1. **[CONTEXT.md](CONTEXT.md)**: the key terms. About 5 minutes.
2. **[docs/product.md](docs/product.md)**: Product Vision & Design Rationale (in Chinese): why the project exists, how its core concepts were derived, and what the POC must prove. Start with §1.2 (design journey) and §11 (acceptance). Detailed technical specs come later.
3. **[AGENTS.md](AGENTS.md)**: how we work, for people and coding agents alike. Read it before your first change.

Then pick a task from the GitHub issues.

See the [quick start](#quick-start-with-docker-compose) or [other commands](AGENTS.md#build-and-verify).

<br>

<p align="center">
  <img src="./assets/brand/logo.svg" alt="" width="36"><br>
  <sub>Internal Hackfest project · <a href="https://context-radar-lab.naturaltruffle9.chatgpt.site/">Concept site</a></sub>
</p>
