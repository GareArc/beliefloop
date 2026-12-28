# Private evaluation sets

The validation set and the final holdout are not in this repository. Whoever builds or tunes a variant must not read them, and this page says nothing about their content. The [protocol](../../../../docs/retrieval-research.md#protocol-of-the-private-sets) says who may.

An agent that was given no variant and no result of an experiment wrote both sets on 27 December 2026. [manifest.json](manifest.json) is its public description: the number of cases, their categories and a hash of every file. It was published before the first run.

| | Validation | Final holdout |
|---|---:|---:|
| Cases, expectations | 8, 17 | 8, 17 |
| Direct · indirect over 2 or 3 stated steps · related pair | 4 · 5 · 1 | 4 · 5 · 1 |
| Counterevidence or exception · ambiguous · insufficient · control | 2 · 1 · 1 · 3 | 2 · 1 · 1 · 3 |
| Cases with several Seeds that are unrelated, related | 3, 2 | 3, 2 |

Limits that its author states: one agent wrote both sets and their labels, so they share a style, and validation predicts the holdout better than foreign material would. The cases of a set share their known records. No person has confirmed a label. Nothing technical keeps another agent of the same environment from reading the files.

Whoever holds the files can check and run them:

```sh
bun run eval:investigator check --version 3 --cases <folder>      # no key
bun run eval:investigator run --version 3 --cases <folder> --only <ids> --experiment <name> --arm <arm> --out <dir outside the repository>
bun run audit:investigation --in <dir> --out <file outside the repository> --version 3 --cases <folder>
```

Only aggregates leave the evaluator: outcomes by category, tokens and cost. The audit file names cases and topics, so it stays private too.
