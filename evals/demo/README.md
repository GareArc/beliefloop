# Development demo

One story from end to end in the workspace: a team rule, a merged pull request that departs from it, a published finding, a discussion, one answer, a later pull request that the answer bears on, and an update of the rule that retires the old one.

**It is development material and proves nothing about quality.** Prompts and rules are tuned on the same scenario. It never uses the locked worlds of Gate 3 or the [real corpus](../corpus/README.md).

| Real | Simulated |
|---|---|
| Models, extraction, investigation, review, publication, Dream, database, HTTP API, the reader of GitHub's REST API | The documents and pull requests ([scenario](../development/scenario.ts)), GitHub itself (a small local server that says so in each answer), the people and what they say |

A question waits 45 seconds for its review instead of 10 minutes. `GET /api/session` says this, and the workspace shows it.

## Run it

```sh
bun install
docker compose up -d --wait db
export DEEPSEEK_API_KEY=…
bun run demo:start          # http://127.0.0.1:3100, databases beliefloop_demo and beliefloop_demo_memory
bun run demo:walk           # in a second terminal: plays and checks the whole story, about 15 minutes, paid
```

- `demo:walk --until inspect` stops after the first findings, so that a person can discuss and resolve in the browser. The walk starts on an empty demo only.
- To merge the later pull request by hand: `curl -X POST http://127.0.0.1:3101/merge/mobileLimit`, then sync the repository in the workspace.
- Stop the server and start it again to continue where it was. `demo:walk --verify dist/demo-walk.json` then checks that the recorded IDs still stand.
- `demo:reset` drops the databases of the demo. It refuses any other name.
- `PORT` moves the workspace, and its GitHub listens on the next port.

`demo:walk` uses HTTP only and prints each check. It exits with 1 if one failed and writes its record to `dist/demo-walk.json`. `not observed` names something that the models did not bring up in this run, such as an ordinary finding. It counts neither as passed nor as failed.

## Replay without a model

```sh
bun run demo:replay
```

It serves `replay.json.gz` in this folder, the rows of one finished real run, from a throwaway copy that goes when the server stops. The session has the mode `replay` and names the date and the build. Nothing is computed: no model, no key, no collection and no dispatch. You can read, comment and resolve in the copy. A new conclusion or document stays pending there, because nothing would read it.

`demo:walk --verify evals/demo/walk.json` checks the replay by the IDs of that run.

`demo:capture` writes both files after a walk without a failed check. Of the recorded calls it keeps what was searched, opened and waited for, and leaves out what models were sent and answered and every other intermediate result. Questions that were not published stay in the file, because the replay hides them in the same way as the live workspace. It refuses a database that holds anything but the invented scenario, or that contains something that looks like a key or an address.

## Runs with real models

Every walk that was started on the integrated build is listed, whatever its result.

| Run | Build, runtime | Result | Minutes | Known tokens | Published, suppressed |
|---|---|---|---|---|---|
| 1 | `8f083a1`, `41eb898` | **Failed at *maintain***: 30 passed, 1 failed, 2 not observed ([record](runs/1-failed.json)) | 15 | 1,328,635, and 2 calls unknown | 7, 19 |
| 2 | `437f515`, `84881f1` | **Aborted by the provider**, out of credit (HTTP 402), in *inspect*. All checks until then passed. Neither passed nor failed | 2 | 159,591, and 23 calls unknown | none |

**Run 1** left the old limit of 20 MB active after the rule had changed to 50 MB. Both searches of Dream had found the old rule, at rank 14 and 15, but Dream showed the model only the first eight records, and those were inferences and answers about the same conflict. `84881f1` puts records of the same kind first. Not observed were a priority finding and a Topic with enough published findings.

`bun run test:web` ran twice against the live server of run 1: 16 of 17 checks passed both times, one of them skipped because there was no priority finding. The failed check read the comment field before the page had cleared it. `6238929` lets the test wait, and it has not run against a live server since.

**There is no `replay.json.gz` yet**, so `demo:replay` has nothing to serve. It is written after the first walk without a failed check.
