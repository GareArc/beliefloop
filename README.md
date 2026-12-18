<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/wordmark-dark.svg">
    <img alt="BeliefLoop" src="./assets/brand/wordmark.svg" width="280">
  </picture>
</p>

<h3 align="center">Change doesn't wait. Neither should understanding.</h3>

<p align="center">
  BeliefLoop notices when related products drift apart, asks the people who know why,<br>
  and remembers their answer for next time.
</p>

<br>

## What it is

When one team changes a shared contract, other teams often don't find out until something breaks. BeliefLoop watches changes such as PRs and docs, compares them with what the organization already believes, and asks a question when the two don't match. A person's answer is saved and used in later checks.

This repository is an internal Hackfest proof of concept. **Right now it holds the product spec and the team workflow. There is no code yet.**

## How it works

<p align="center">
  <img src="./assets/brand/dual-orbit.svg" alt="Two loops side by side. External signals such as PRs, docs and events feed the Observed World on the left. Candidate beliefs feed the Believed World on the right. A Compare step between them asks a human; their feedback drives learning, and only new evidence updates what is observed." width="820">
</p>

- **Observed World:** what has actually been checked in PRs, code and docs.
- **Believed World:** what the organization understands and intends, stored as small, sourced statements called *Beliefs*.
- When the two don't match, BeliefLoop **asks a person**. Their answer updates the Beliefs, and the next check uses it.

## Architecture

<p align="center">
  <img src="./assets/brand/architecture.svg" alt="Signals such as PRs and docs reach the Provider, which keeps the original files in the SourceStore and sends candidate Beliefs to the Lifecycle Manager. The Lifecycle Manager is the only writer to the Belief Space. Projections index the Belief Space for the Cognitive Interface, which the Investigator and Dream use to read. Both send changes back through the Lifecycle Manager. The Investigator sends findings to the Review Board, and human feedback returns as a new signal." width="820">
</p>

- **Provider** takes in PRs, docs and human feedback. It keeps the original files in the **SourceStore** and turns them into candidate Beliefs.
- **Lifecycle Manager** is the only part that writes to the **Belief Space**. Every change goes through it.
- **Investigator** looks for gaps and sends them to the **Review Board**, which asks the right person. **Dream** tidies the Beliefs in the background, merging duplicates and retiring stale ones.
- Both read through the **Cognitive Interface**, which can sit on more than one search index.

Details are in [docs/architecture.md](docs/architecture.md).

## Getting started

New to the project? Read these in order.

1. **[CONTEXT.md](CONTEXT.md)**: the key terms. About 5 minutes.
2. **[docs/product.md](docs/product.md)**: the full product spec (in Chinese). Start with sections 1 and 11.
3. **[AGENTS.md](AGENTS.md)**: how we work, for people and coding agents alike. Read it before your first change.

Then pick a task from the GitHub issues.

<br>

<p align="center">
  <img src="./assets/brand/logo.svg" alt="" width="36"><br>
  <sub>Internal Hackfest project · <a href="https://context-radar-lab.naturaltruffle9.chatgpt.site/">Concept site</a></sub>
</p>
