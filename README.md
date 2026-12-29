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

**What works today.** The whole loop runs: collecting PRs and documents, extracting Beliefs, looking for gaps, reviewing and publishing a question, discussing and resolving it, and using the answer later. It has a web workspace with a Google sign-in, and an [HTTP API](docs/api.md) for everything in it.

**What does not yet.** The first setup with a code, most settings, the read-only assistant, notifications and analytics have an API and no screen ([#144](https://github.com/GareArc/beliefloop/issues/144), [#145](https://github.com/GareArc/beliefloop/issues/145)). Whether feedback reliably improves later judgments is [not proven](docs/acceptance.md): [Gate 3](https://github.com/GareArc/beliefloop/issues/34) is open.

## Quick start with Docker Compose

You need Docker with Compose v2 and an OAuth client in a Google Workspace. Nothing else has to be installed.

1. In the Google Cloud console, create an OAuth client of the type *Web application* with the redirect URI `http://localhost:3000/api/auth/google/callback`. [Step by step](docs/deployment.md#1-register-the-sign-in-at-google).
2. `cp .env.example .env` and fill in:
   - `SESSION_SECRET` and `SETTINGS_ENCRYPTION_KEY`: two different random values, each from `openssl rand -hex 32`
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_ALLOWED_DOMAIN`: the client and the domain of your Workspace
   - `BOOTSTRAP_ADMIN_EMAIL`: your own address in that domain. It becomes the first Admin
3. Start it:

```sh
docker compose up --build --wait
curl -fsS http://127.0.0.1:3000/readyz
```

`ready: true` stands for both databases and the sign-in settings. If something is missing, the server refuses every request and names the setting there and in `docker compose logs app`.

**Open [localhost:3000](http://localhost:3000) and sign in** with the address of `BOOTSTRAP_ADMIN_EMAIL`. The Inbox is empty at first, and **Workspace setup** shows the next steps. The first start stores the sign-in, so its four variables can then leave `.env`.

**Models are set up in the product**, so `.env` needs no key for them. Until there is a model, whatever comes in waits, and nothing costs money.

**To work on the code**, see [development](docs/development.md): the frontend needs Node and pnpm, the backend Bun, and neither needs the other.

**A server for your team** needs HTTPS and a domain name: see [deployment](docs/deployment.md), which also covers an [external database](docs/deployment.md#an-external-database), roles, backup and troubleshooting. By default the app listens on `127.0.0.1` only, so put a reverse proxy in front of it. The database has no port on the machine.

Stop with `docker compose down`. The data stays in the folder `volumes/`, and the next start goes on with it. Only deleting the folder deletes the data.

### Try a real change

As an Admin. Use only material that is approved for the shared workspace and for the provider of the model.

1. **Choose a model.** In the workspace menu open **Models**, add a [provider](docs/model-platform.md#setting-up-a-model) with its key, choose a model and start paid work. From then on the server calls it [on its own](docs/paid-work.md).
2. **Add a team rule.** In **Data sources**, *Team documents*, add a short document, mark it as team guidance, look at the preview and submit it. Its Beliefs appear in **Knowledge**.
3. **Add a repository.** In **Data sources**, *GitHub pull requests*, add `owner/name`. PRs merged from now on are collected. **Sync** looks for new ones at once, and a **backfill** with a start date brings earlier ones. A private repository needs a read-only `GITHUB_TOKEN` in `.env` and another `docker compose up --wait`, because its setting has no screen yet.
4. **Follow it in Activity.** A change may lead to no question, which is a valid result. Most questions wait about ten minutes for their final review.
5. **Answer a question.** Open it in **Inbox** or **All findings**, and follow its evidence to the original lines. Discuss it, then resolve it once with a conclusion. The discussion is frozen and becomes a source, which a later check can cite.

### Explore a populated workspace without a key

This needs no Google client and no model. With Docker running and [both projects installed](docs/development.md), run each in a terminal of its own:

```sh
cd backend && bun run db:start && bun run demo:replay
cd web && VITE_API_TARGET=http://127.0.0.1:3100 pnpm dev
```

Open [localhost:5173](http://localhost:5173). It shows a recorded run in a throwaway copy, with invented material and simulated members. New input stays pending. The [demo guide](backend/evals/demo/README.md) also has the live walkthrough.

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
| [Distiller](docs/architecture.md#distiller) | A sample of related Beliefs | Cited Briefs for inspection. Deferred: it was [tried](backend/evals/tracer-bullets.md#distiller-pilot) and is no part of the product |

For example, a new PR adds a field to one account creation path. **Investigator** checks what that change means for another product. Later, with no new PR, **Skeptic** might revisit the shared contract and the other product’s code and ask, “Does another initializer set this field?” A missing line in one snippet leaves that question open.

**Publication.** Runtime records each Judgment before effects. Beliefs are immediately eligible for investigation. Only Ticket candidates wait for stability and a final Skeptic check. Publication locks the evidence and Tag references.

**Feedback.** Discuss a Ticket, then resolve it once with a conclusion. The complete attributed snapshot goes to the Human Provider. Later checks can cite a new scoped assertion. Read status is personal. A read-only query never writes cognition.

The [MVP baseline](docs/mvp-sprint.md) has the scope and the acceptance of the first version, and [architecture](docs/architecture.md#target-and-implementation) says what is implemented.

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
