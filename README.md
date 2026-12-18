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
  <img src="./assets/brand/architecture.svg" alt="External signals flow to the Interpreter, which proposes belief candidates to the Lifecycle Manager; it commits to the canonical Belief Space, which syncs Memory Projections; the Investigator reads through the Cognitive Interface and raises insights and questions." width="860">
</p>

- The **Interpreter** reads new changes and turns them into *Beliefs*: small, sourced statements about the product.
- The **Investigator** compares Beliefs and asks a person when something looks off.
- Every Belief is stored, with its history, in one place: the **Belief Space**.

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
