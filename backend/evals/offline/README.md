# Offline evaluation

Shows what a change to one module does to the development cases of the Investigator, the Skeptic and Dream, before anybody pays for a run. It needs no key and no network and costs nothing.

**A script answers in place of the model, and it reads the expectations.** So this checks the code around the model: retrieval, what a role is shown, references, Seed coverage, limits and usage. It says nothing about cognition, and a change to a prompt changes nothing here. For that, use the paid runs of the [Investigator](../investigator/README.md), the [Skeptic](../skeptic/README.md) and [Dream](../dream/README.md).

## Work on one module

```sh
git switch main
bun run eval:offline run --suite dream --out /tmp/baseline.json     # before the change
git switch my-branch
bun run eval:offline run --suite dream --out /tmp/current.json      # after it
bun run eval:offline compare /tmp/baseline.json /tmp/current.json --out /tmp/diff.json
```

| You work on | Use |
|---|---|
| Investigator, Skeptic or Dream | `--suite investigator`, `skeptic` or `dream`, or several with commas. Without it, all three run in about two seconds |
| Memory | `--retrieval memory` for both runs. It searches with the real Memory and a simulated encoder, and needs the local database: `docker compose up -d --wait db`. Without it, a search only matches words in memory |
| One case | `--only <case>,<case>` |

`run` prints a short report and ends with 1 if there is a deterministic failure. `compare` ends with 1 only if there is one that the baseline does not have. Both end with 2 if they refuse to start.

## Read the result

A **deterministic failure** is something that code can tell:

| Kind | Meaning |
|---|---|
| `retrieval_miss` | No read returned a record that the labels need. The Investigator cases name none, so they never report it |
| `retrieval_unavailable` | A search was not answered, so whether something was missed is unknown |
| `missing_citation` | An output does not cite the record that the labels name |
| `invalid_reference` | An answer or a judgment names what the run did not open |
| `uncovered_seed` | A Seed has no valid answer |
| `unsupported_output` | The labels expect no output there |
| `call_cap` | The calls of the budget ended the run |
| `refused_answer`, `run_failed` | Code did not accept an answer for another reason, or the run broke |

An **observation** is any other difference from what a person expects, such as another verdict. It is reported and never fails a run. `score` holds what the scorer of the suite says.

Unknown is never zero. A counter has `known` and `unknownCalls`, and the script reports no tokens, so all of them are unknown. `retrieval: null` means that nothing was recorded.

The same code on the same cases gives the same file, so any difference comes from a change. `compare` warns if the inputs, the retrieval or the limits were not the same.

## Limits

- Only the three suites in [offline-suites.ts](../../scripts/offline-suites.ts) can run. Any other name is refused, and so is a summary path inside `evals/`. A new suite needs an entry there and only development material.
- A summary quotes the invented cases. It holds no key, address, time or generated ID. Keep it outside the repository, and do not put it in the product.
- The [summary schema](../../scripts/offline-summary.ts) has version 1. A summary of another version is refused, so record the baseline again.
