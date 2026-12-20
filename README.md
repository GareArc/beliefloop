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

This repository is an internal Hackfest proof of concept. **Right now it holds the product rationale, the agreed contract-first architecture and a runnable foundation. Executable contracts and the cognitive modules are pending.**

## How it works

<p align="center">
  <img src="./assets/brand/dual-orbit.svg" alt="Two loops side by side. External signals such as PRs, docs and events feed the Observed World on the left. Candidate beliefs feed the Believed World on the right. A Compare step between them asks a human; their feedback drives learning, and only new evidence updates what is observed." width="820">
</p>

- **Observed World:** what has actually been checked in PRs, code and docs.
- **Believed World:** what the organization understands and intends, stored as small, sourced statements called *Beliefs*.
- When the two don't match, BeliefLoop **asks a person**. Their answer updates the Beliefs, and the next check uses it.

## Architecture

<p align="center">
  <img src="./assets/brand/architecture.svg" alt="Belief Space sits in the center. Above it, PRs, docs and feedback arrive as signals to Providers, which prepare raw sources and drafts for atomic admission through the Lifecycle Manager, the only writer to Belief Space. Below it, Memory Projections feed the Cognitive Interface, which Investigator, Dream and the optional Distiller read from. Both send their changes back through the Lifecycle Manager. Investigator sends findings to the Cognitive Board, and feedback returns as new signals." width="680">
</p>

- **Providers** turn incoming PRs, docs and human feedback into candidate Beliefs. They prepare original snapshots and drafts for all-or-nothing admission via Lifecycle.
- **Lifecycle Manager** is the only part that writes to the **Belief Space**. Every change goes through it.
- **Memory Projections** index the Belief Space. **Investigator** and **Dream** read it through the **Cognitive Interface**.
- **Investigator** explores independent Seeds, creates new inferred Beliefs and proposes questions for the **Cognitive Board**, where people answer. Their feedback comes back in as a new signal.
- **Dream** alone maintains existing Beliefs. It merges equivalent Inferred Beliefs and retires superseded claims when supported; Observed and Asserted keep their historical semantics.
- **Distiller** can summarize sampled Beliefs into cited Briefs for people to inspect. Provider use is experimental and off by default. See the [pilot results](evals/tracer-bullets.md#distiller-pilot).

The POC uses one shared Belief Space for admitted team material. Details are in [docs/architecture.md](docs/architecture.md).

## Getting started

New to the project? Read these in order.

1. **[CONTEXT.md](CONTEXT.md)**: the key terms. About 5 minutes.
2. **[docs/product.md](docs/product.md)**: Product Vision & Design Rationale (in Chinese): why the project exists, how its core concepts were derived, and what the POC must prove. Start with §1.2 (design journey) and §11 (acceptance). Detailed technical specs come later.
3. **[AGENTS.md](AGENTS.md)**: how we work, for people and coding agents alike. Read it before your first change.

Then pick a task from the GitHub issues.

To run it, use `docker compose up --build --wait` and open `http://127.0.0.1:3000/readyz`. No model credentials are needed. Other commands are in [AGENTS.md](AGENTS.md#build-test-verify).

<br>

<p align="center">
  <img src="./assets/brand/logo.svg" alt="" width="36"><br>
  <sub>Internal Hackfest project · <a href="https://context-radar-lab.naturaltruffle9.chatgpt.site/">Concept site</a></sub>
</p>

