# Gate 3 evaluation

Does human feedback change a later judgment of new material, through the whole product and not by accident? The runner starts three worlds from identical cognition, gives two of them different feedback about the same Ticket, and then admits the same change to all three. Issue #34 holds the acceptance criteria. What the locked runs gave is in [results.md](results.md). After the repair, the old group ran as a [regression](regression.md), and a [new group](new-group.md) ran once, with failures. After the repairs that followed, a [second new group](new-group-2.md) ran once, again with failures. The rules below were written before any locked run.

| Group | Inputs | Use |
|---|---|---|
| `development` | [development/](development), from the invented scenario in `evals/development` | Finding faults in the runner. It is no evidence for Gate 3. |
| `regression` | [publishing-defaults](../publishing-defaults/README.md) | Regression only, never acceptance. This was the locked group of the runs in [results.md](results.md). The team knows it, and the product was changed because of its results. |
| `external` | A folder outside the repository | Acceptance. Written by someone who changes no prompt, and locked by one hash before the first run. |

`prepare` and `run` refuse the last two unless the checkout is clean, is on the commit that `--sha` names, and holds the old inputs and labels, the loaders and the scorer as they were locked. For an external group, every command also refuses if the hash of the folder is not the one in `--hash`. A plan and a report say at the top which kind of evidence they are.

### An external group

The folder has the shape of [development/](development): `expectations.json` and `inputs/` with `manifest.json`, `replies.json` and the captures. The hash covers every file in it:

```sh
cd <folder> && find . -type f | LC_ALL=C sort | xargs sha256sum | sha256sum
bun run eval:gate3 check --folder <folder>    # prints the hash and what the runner could not use, and no content
```

## Commands

Start the database with `docker compose up -d --wait db`. Keep `--out` outside the repository.

```sh
bun run eval:gate3 selftest                                             # simulated model
bun run eval:gate3 prepare --group development --out <dir>
bun run eval:gate3 prepare --group regression --sha <sha> --out <dir>
bun run eval:gate3 prepare --group external --folder <folder> --hash <hash> --sha <sha> --out <dir>
bun run eval:gate3 run --out <dir> --repetition 1                       # paid
bun run eval:gate3 replay --out <dir>                                   # every model disabled
bun run eval:gate3 score --out <dir>                                    # no model, no database
bun run eval:gate3 drop --out <dir>                                     # drops the databases of <dir>
```

A repetition number runs once. A repetition that failed or ended early keeps its number and its place in the report. SIGINT or SIGTERM ends a run at once. The report then calls the repetition broken, takes what was cut off as invalid, and names the calls whose usage nobody knows.

`score` writes three files. `report.md` and `result.json` hold claims, questions and reasons, so they stay outside the repository for a group that has to stay unseen. `summary.json` holds every check with its result, the usage and how the feedback came in, and no word of the inputs. Checks that were not judged stand in a table of their own. A new result goes into a new file next to [results.md](results.md), which stays as it is.

## One repetition

1. For each distinct list of known captures, the runner builds one state with the real composition: it admits and investigates the captures in order, restarts the application while questions wait in their quiet window, and publishes what the last review lets stand.
2. Each world and each case gets a copy of the databases of its state (`create database … template …`). Hashes of every table and the results of the same searches show that a copy equals its original. Both are searched right after a start, because cluster labels live in the process.
3. The runner chooses the Ticket to resolve by a fixed rule: the one whose evidence spans the most known captures, then one that notifies before one on the board, then the oldest.
4. Two people have the same neutral discussion on it in every world. World A and world B end it with their own conclusion. The control leaves it open.
5. The resolution goes through the Human Provider. The runner then resolves and delivers it a second time.
6. After the state has settled, the incoming capture is admitted, investigated, held, reviewed and published, again across a restart.

Nothing that a model sees names a world, a case, a reply or an expected action. `plan.json` holds no expected action, so the runner does not know them either.

**What differs from a normal start.** The quiet window is 5 minutes and not 10, which the report shows as a difference from the defaults. It must stay longer than one investigation. Otherwise a question is reviewed before the evidence of the same change is complete. All model calls pass a local forwarder. It changes nothing in them, but gives the same answer to the same extraction request in every state of a repetition, so that the worlds differ in their feedback only. For this, the Providers use a profile of their own with the same model. Judgments and reviews are always fresh.

## Checks

`checkWorld` in [expectations.ts](../expectations.ts) decides about formation, retrieval, adoption and decision, and is used unchanged on the Investigator's judgment of the incoming change. The scorer adds these checks, and a state passes only if all of them do:

- The feedback came from the resolution of a published Ticket. Without a Ticket, the same words come as a statement, and this check fails.
- The asserted Belief cites lines of the confirmed conclusion and nothing else.
- The asserted Belief was opened, and not only found.
- People saw what was expected: a published Ticket on the required evidence, or none.
- The trace of the resolved Ticket names the reuse.
- A repeated resolution and delivery changes nothing and asks no model.
- For a case, one single decision rests on all required evidence.
- The state ran to its end. Retries that recovered are listed and do not fail it.

Checks of the whole group: identical databases and searches at the start, the same incoming Beliefs, the same instructions and tools (apart from the Seeds that a tool lists), no words of the evaluator in any request, a restart between commit and publication, and old judgments, Tickets and Sources that resolve to identical bytes with every model disabled.

A check without an occasion counts as `not checked`, and never as a pass.

## Limits

- The runner drains the investigations. It does not run the periodic maintenance (Dream) nor collection.
- The scorer shows that a decision rests on the feedback. A person still has to compare the reply, the adopted claims and the written reasons, which the report prints.
- The incoming extraction is shared within a repetition. Its variance shows only between repetitions.
- Usage of a shared extraction counts in every state that recorded it. The table of the calls that reached the vendor counts it once.
- Records hold cognition, reads, decisions and charges. They hold neither the requests to a model nor its raw answers.

## The first locked run

This section and those under it record the terms of the runs in [results.md](results.md), when `regression` was the locked group.

Fixed and committed before repetition 1. Nothing here, no input, label, prompt, setting and no line of the scorer, changes after that.

- **Build.** Commit `5abe04bac3b77103a89d90c9fa111eee25cb273f`, run from a clean checkout of exactly this commit. Its product code is that of the integration build `41eb898`.
- **Scoring version.** Git blobs at that commit: `scripts/eval-gate3-score.ts` `ef987f4c`, `evals/expectations.ts` `debcf173`, `scripts/eval-gate3-run.ts` `b6344473`, `scripts/eval-gate3-replay.ts` `5a96e4fd`, `scripts/eval-gate3-forwarder.ts` `86bfffed`. Locked inputs: tree `332eeb64` of `evals/publishing-defaults`.
- **Model.** `deepseek-flash` for every role and the local embedding, from `models.yaml` blob `9630fcdb`.
- **Settings.** The defaults, except `candidates.quietMs`: 300000 and not 600000. This is a deviation from the product.
- **Repetitions.** Three, each the whole group of 8 states on 4 prepared states, with a budget of 15 million tokens for all. At most 4 states run at the same time in one repetition, and repetitions may overlap.
- **Report.** Every repetition that was started. A repetition is repeated only if it broke for an infrastructure reason: the process ended, or a state could not finish because the vendor, the network or the database failed. It then stays in the report as broken, with the reason. A wrong or missing judgment is a result.
- **Budget.** If the spent tokens show that the next repetition will not fit, it is not started without a new decision, and the report says so.
- **Scorer.** If it turns out to be wrong after results were seen, it stays as it is. The report describes the fault next to the original score.

### Interruption by the provider

Written on 2026-12-25 after repetitions 1 and 2 were stopped and before anyone scored either. The model vendor refused calls for lack of credit (HTTP 402, reported from about 07:26:39 UTC). Seen until then: the progress log, with its steps, durations and token counts, which also shows that worlds A and B got their feedback as a statement because no Ticket was there to resolve.

- **What is invalid.** A state with a refused call of its own, a state that was cut off, and every state built on an invalid one. It counts as neither passed nor failed. So does a check of the group that needs such a state. A state that ended before the first refusal keeps its result, whatever it is.
- **How it goes on.** A repetition cannot be resumed. The answers that all its states share live in the process, so a state that runs later would get another extraction of the incoming change than the other worlds. Both repetitions therefore stay in the report as aborted by the provider, with the results of their valid states. Three whole repetitions with the numbers 3, 4 and 5 take their place, whatever repetitions 1 and 2 show.
- **What changes.** Only that the runner stops at the first refusal that no retry can mend (401 or 402). The product, inputs, labels, prompts, settings and scorer stay as fixed above.
- **Commit of repetitions 3 to 5.** `2b544444cb29132147d5243ca1d256fcdd172b06`. Against `5abe04b` it changes the runner's stop, the marks for invalid states and this file. `src`, `contracts`, the migrations, `models.yaml`, the locked inputs and the scorer are identical.
- **What was known by then.** The valid states of repetition 1 had been scored when the stop was written. It cannot change a result: it acts only after a refusal.

### Reduced plan

Written on 2026-12-25 before repetition 3 was started, so before any result of it exists. The failures of repetition 1 were known.

- **What changes.** Repetition 3 runs alone and complete, on the same commit and terms, and is reported whatever it shows. Repetitions 4 and 5 are open: not started, and neither passed nor failed. They need a decision of their own.
- **Why.** Cost. In repetition 1 the final review suppressed questions about a difference that no recorded rule forbids, as its policy says. The owner decides whether that policy stays. Two more repetitions of a policy that may change would spend the budget too early.
- **What follows.** One complete repetition does not meet the three that this evaluation planned. A report on it has to say so, and it shows nothing about variance.
- **If the policy or a prompt changes because of these results,** the locked inputs are no longer unseen for that change. A later run has to say so or use new inputs.
