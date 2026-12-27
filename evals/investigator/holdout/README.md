# Private evaluation sets

The validation set and the final holdout are not in this repository. Whoever builds or tunes a variant must not read them, and this page says nothing about their content. The [protocol](../../../docs/retrieval-research.md#protocol-of-the-private-sets) says who may.

An agent that was given no variant and no result of an experiment writes both sets. `manifest.json` is its public description: the number of cases, their categories and a hash of every file. It is published before the first run. **While that file is missing, no private set is frozen and no result may claim one.**

Whoever holds the files can check and run them:

```sh
bun run eval:investigator check --version 3 --cases <folder>      # no key
bun run eval:investigator run --version 3 --cases <folder> --only <ids> --experiment <name> --arm <arm> --out <dir outside the repository>
bun run audit:investigation --in <dir> --out <file outside the repository> --version 3 --cases <folder>
```

Only aggregates leave the evaluator: outcomes by category, tokens and cost. The audit file names cases and topics, so it stays private too.
