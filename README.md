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

This repository is an internal Hackfest proof of concept. **Implemented today** — the cognitive core, Providers, Memory, the Investigator, Runtime and Runner with model access, Trace, and the shared contracts. `bun run investigate:demo` runs a small scenario with the real model. Dream and Interaction (Alerts and Conversation) are still planned. Until Interaction exists, the app starts and reports readiness but begins no investigation by itself.

## How it works

<p align="center">
  <img src="./assets/brand/dual-orbit.svg" alt="Two loops side by side. External signals such as PRs, docs and events feed the Observed World on the left. Candidate beliefs feed the Believed World on the right. A Compare step between them asks a human; their feedback drives learning, and only new evidence updates what is observed." width="820">
</p>

- **Observed World:** what has actually been checked in PRs, code and docs.
- **Believed World:** what the organization understands and intends, stored as small, sourced statements called *Beliefs*.
- When the two don't match, BeliefLoop **asks a person**. What they confirm is saved as new Beliefs, and the next check uses it.

## Architecture

<p align="center">
  <img src="./assets/brand/architecture.svg" alt="Providers submit snapshots and drafts through Lifecycle to Belief Space. Projections serve the Cognitive Interface. Investigator and optional Skeptic raise questions that people see as Alerts. Dream maintains Beliefs. Optional Distiller produces Briefs. Feedback that a person confirms in a Conversation returns through a Provider." width="680">
</p>

- **Providers** turn incoming PRs, docs and human feedback into candidate Beliefs. They prepare original snapshots and drafts for all-or-nothing admission via Lifecycle.
- **Lifecycle Manager** is the only part that writes to the **Belief Space**. Every change goes through it.
- **Memory Projections** index the shared Belief Space. Roles use the **Cognitive Interface** to find related claims and inspect their evidence.

### Who looks for gaps?

| Role | Starting point | Result |
|---|---|---|
| [Investigator](docs/architecture.md#investigator) | A new change, feedback or an explicit target. Each Seed is independent, even in a batch. | An inference, a question that people see as an Alert, or a recorded result with no finding. An Alert can also notify someone. |
| [Skeptic](docs/architecture.md#optional-skeptic-policy) | An occasional sample of existing observations and assertions, even with no new PR. Optional and off by default. | A question grounded in at least two distinct Beliefs it read, or no question. Any new open inference must be the target of a question. Its Alerts stay in the feed and notify nobody. |
| [Dream](docs/architecture.md#dream-best-effort) | Recent changes and related Beliefs. | Maintains existing Beliefs. Only Inferred Beliefs can be revised or semantically merged. Superseded observations and assertions retain their history. |
| [Distiller](docs/architecture.md#distiller) | A sample of related Beliefs. Optional and read-only. | Cited Briefs for inspection. Using Briefs as Provider context is [experimental](evals/tracer-bullets.md#distiller-pilot) and off by default. |

For example, a new PR adds a field to one account creation path. **Investigator** checks what that change means for another product. Later, with no new PR, **Skeptic** might revisit the shared contract and the other product’s code and ask, “Does another initializer set this field?” A missing line in one snippet leaves that question open.

**How a question reaches a person.** Investigator and Skeptic record a [Judgment](docs/architecture.md#judgment-and-review-handoff). Runtime submits any proposed Beliefs through Lifecycle, then hands the questions over for publication. If publication is interrupted, Runtime can resume from the recorded Judgment without asking the model again.

**How people answer** (planned). An Alert is a finding from one moment, not a ticket to close. People read it, check its evidence and mark it read or unread. In a separate [Conversation](docs/architecture.md#human-interaction) they can ask about existing Beliefs, reference any Alerts or teach something new. Nothing is learned from the discussion itself. Only feedback that a person explicitly confirms goes through the Human Provider and informs the next check.

## Getting started

New to the project? Read these in order.

1. **[CONTEXT.md](CONTEXT.md)**: the key terms. About 5 minutes.
2. **[docs/product.md](docs/product.md)**: Product Vision & Design Rationale (in Chinese): why the project exists, how its core concepts were derived, and what the POC must prove. Start with §1.2 (design journey) and §11 (acceptance). Detailed technical specs come later.
3. **[AGENTS.md](AGENTS.md)**: how we work, for people and coding agents alike. Read it before your first change.

Then pick a task from the GitHub issues.

To run it, use `docker compose up --build --wait` and open `http://127.0.0.1:3000/readyz`. One PostgreSQL server holds two databases: Core (`DATABASE_URL`) and the derived Memory database (`MEMORY_DATABASE_URL`), which the app creates if it is missing. To run from source, copy `.env.example` to `.env`. No model credentials are needed. Other commands are in [AGENTS.md](AGENTS.md#build-test-verify).

<br>

<p align="center">
  <img src="./assets/brand/logo.svg" alt="" width="36"><br>
  <sub>Internal Hackfest project · <a href="https://context-radar-lab.naturaltruffle9.chatgpt.site/">Concept site</a></sub>
</p>

