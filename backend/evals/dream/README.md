# Dream evaluation

**Development material.** Twelve small invented cases that anybody may read and tune against. A good result says that the path works on them, not how well Dream judges unseen material. Nothing here comes from the inputs of an acceptance gate.

| File | What it holds |
|---|---|
| `cases.json` | The records that a person wrote, in the form in which a Provider would admit them. All cases share the background. Each adds a few records and names the one that Dream checks |
| `expectations.json` | **Evaluator only.** What a person expects of each case, written before the first run |

Never put an expectation, a case name or their wording in a prompt.

To see what a change to the code does without a key, use the [offline evaluation](../offline/README.md).

## Run it

```sh
docker compose up -d --wait db
export DEEPSEEK_API_KEY=…
bun run eval:dream run --out <dir outside the repository> --runs 2   # paid, one or two calls per case
bun run eval:dream score --out <dir>                                 # no key
```

One run takes one case on a database of its own, which it drops. Search, exact reads, Lifecycle and Trace are real. The trigger is given by the case, so this does not test the schedule: see the [unit](../../tests/unit/runtime/maintenance.test.ts) and [integration](../../tests/integration/maintenance.test.ts) tests.

`<dir>` holds the recorded events with the raw answers of the model. Do not commit it.

## Read the score

- `passed`: the outcome, the retired records and their replacements are all as expected.
- `wronglyRetired`: a record was retired that a person would keep. This is the worse mistake.
- `missed`: a record was kept that a person would retire.
- `failed`: the run ended with an error.
- `usage`: calls and tokens per model and purpose. `known` adds up what was reported, and `unknownCalls` counts the calls that reported nothing. The local embedding model never reports tokens.

**Limits.** No model extracted the records, and the scopes are cleaner than extracted ones. The Belief Space holds fewer than 15 of them, so the search finds nearly everything, and nothing is shown about retrieval in a large space.
