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

## How it works

<p align="center">
  <img src="./assets/brand/dual-orbit.svg" alt="Two loops side by side. External signals such as PRs, docs and events feed the Observed World on the left. Candidate beliefs feed the Believed World on the right. A Compare step between them asks a human; their feedback drives learning, and only new evidence updates what is observed." width="820">
</p>

- **Observed World:** what has actually been checked in PRs, code and docs.
- **Believed World:** what the organization understands and intends, stored as small, sourced statements called *Beliefs*.
- When the two don't match, BeliefLoop **asks a person**. What they confirm is saved as new Beliefs, and the next check uses it.

## Architecture

```mermaid
flowchart TD
  D["Guidance and merged PRs"] --> P[Providers]
  P --> L[Lifecycle]
  L --> B[Belief Space]
  B --> M[Memory]
  M --> I[Investigator]
  M --> S[Skeptic]
  M --> E[Dream]
  E --> L
  I -->|Inference| L
  I --> C[Candidate]
  S --> C
  C -->|Final check| T[Published Ticket]
  T -->|One confirmed resolution| P
```

- **Providers** turn incoming PRs, docs and human feedback into candidate Beliefs. They prepare original snapshots and drafts for all-or-nothing admission via Lifecycle.
- **Lifecycle Manager** is the only part that writes to the **Belief Space**. Every change goes through it.
- **Memory Projections** index the shared Belief Space. Roles use the **Cognitive Interface** to find related claims and inspect their evidence.

### Who looks for gaps?

| Role | Starting point | Result |
|---|---|---|
| [Investigator](docs/architecture.md#investigator) | Independent Seeds, including timed exploration | New inference, grounded Ticket proposal or no finding |
| [Skeptic](docs/architecture.md#skeptic-policy) | Related claims and pending proposals | Primary conflict discovery and final review before publication |
| [Dream](docs/architecture.md#dream-best-effort) | Random coverage, guidance updates and retired premises | Retire superseded claims, preserve history and re-evaluate affected inferences |
| [Distiller](docs/architecture.md#distiller) | A sample of related Beliefs. Optional and read-only. | Cited Briefs for inspection. Using Briefs as Provider context is [experimental](evals/tracer-bullets.md#distiller-pilot) and off by default. |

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

To run it, use `docker compose up --build --wait` and open `http://127.0.0.1:3000/readyz`. One PostgreSQL server holds two databases: Core (`DATABASE_URL`) and the derived Memory database (`MEMORY_DATABASE_URL`), which the app creates if it is missing. To run from source, copy `.env.example` to `.env`. The app starts without model credentials, but it extracts and investigates only with `DEEPSEEK_API_KEY`, which Compose passes on from your shell or `.env`. With the key it calls a paid model on its own: [what costs money, and how to limit it](docs/paid-work.md). The [demo](evals/demo/README.md) runs one story from a document to a reused answer. Other commands are in [AGENTS.md](AGENTS.md#build-test-verify).

<br>

<p align="center">
  <img src="./assets/brand/logo.svg" alt="" width="36"><br>
  <sub>Internal Hackfest project · <a href="https://context-radar-lab.naturaltruffle9.chatgpt.site/">Concept site</a></sub>
</p>
