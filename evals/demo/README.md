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

`demo:capture` writes both files after a walk without a failed check. Of the recorded calls it keeps what was searched, opened and waited for and what Dream checked, and leaves out what models were sent and answered and every other intermediate result. Questions that were not published stay in the file, because the replay hides them in the same way as the live workspace. It refuses a database that holds anything but the invented scenario, or that contains something that looks like a key or an address.

## Runs with real models

Every walk that was started on the integrated build is listed, whatever its result.

| Run | Build, runtime | Result | Minutes | Known tokens | Published, suppressed |
|---|---|---|---|---|---|
| 1 | `8f083a1`, `41eb898` | **Failed at *maintain***: 30 passed, 1 failed, 2 not observed ([record](runs/1-failed.json)) | 15 | 1,328,635, and 2 calls unknown | 7, 19 |
| 2 | `437f515`, `84881f1` | **Aborted by the provider**, out of credit (HTTP 402), in *inspect*. All checks until then passed. Neither passed nor failed | 2 | 159,591, and 23 calls unknown | none |
| 3 | `372d87d`, `84881f1` | **Passed**: 39 passed, 0 failed, 1 not observed ([record](runs/3-passed.json)). It was the captured run until run 4 | 23 | 1,909,957 with the browser test and the restart, and 5 calls unknown | 11, 34 |
| 4 | `f840efe`, `a17d288` | **Passed**: 39 passed, 0 failed, 1 not observed ([record](runs/4-passed.json)). It was the captured run until run 5 | 12 | 1,197,602 with the browser test, the restart and the last tasks, and 1 call unknown | 7, 19 |
| 5 | `2ad6edb` | **Passed**: 37 passed, 0 failed, 2 not observed ([record](walk.json)). **This is the captured run** | 18 | 2,390,669 with the browser test, the restart and the last tasks, and 4 calls unknown | 8, 37, and 10 outdated |

**Run 5** ran on the build with the three last repairs of #80: the lines of a change among the evidence, general permissions, and the comparison of questions.

- **The mobile scanner was asked about, with its evidence.** Two published questions ask whether the scanner can take 50 MB from the mobile app. The trace of both leads to the changed line of pull request 46 (`max_attachment_mb: 50`), to the line of the rule about the scanner and to the confirmed conclusion. In an earlier run this question had no line of the change, see [pr80-1-35](../duplicates/README.md#the-mobile-scanner-again).
- **No published question names a capture without a line of it**, 0 of 8.
- **A priority finding was published after the later pull request**, over the whole path. The walk looks for one only in *inspect*, before that, so it reports it as not observed. The browser test then used it.
- **Not observed was also a Topic with enough published findings** at the time of the check.
- `bun run test:web --close` against its live server: exit 0, 18 checks, none skipped. `demo:walk --verify` after a restart: 7 of 7.
- `demo:replay` without a key: `--verify` 7 of 7, `test:web` exit 0 without comments and resolutions, and every record that a list or a reference names could be read. The capture was searched for keys, addresses and local paths and holds none.
- **Four of the 8 questions repeat an earlier one**: two ask again about the web limit, one about the mobile scanner, and the priority question about the mobile limit, which is compared with priority Tickets only.

It cost about 0.50 USD by the balance, more than run 4: 55 questions were raised and not 26. Of its input 1,089,152 tokens were cached and 601,253 were not, and it wrote 700,264 tokens, of which 604,662 were reasoning.

**Run 4** ran on the build before the last repairs. It observed no priority finding.

- `bun run test:web --close` against its live server: exit 0, 18 checks. One of them was skipped, because there was no priority finding. The conclusion that this test writes holds no assertion, and it was read as such.
- `demo:walk --verify` after a restart: 7 of 7.
- **The first capture was refused**, as it should be: it came seconds after the walk, while one task was running. The server was started once more, finished that task and two waiting reviews, and was captured then. The recording therefore also holds the comment and the resolution of the browser test. The walk does not wait for the last tasks, so wait until the workspace is quiet before `demo:capture`.
- `demo:replay` without a key: `--verify` 7 of 7. `test:web`: exit 0, 15 checks, one of them skipped for the same reason, and the check of comments and resolution left out. Each of the five activity filters shows records, also the checks of Dream that changed nothing.
- The capture was searched for keys, addresses and local paths before it was committed. It holds none.

It cost about 0.21 USD by the balance. Of its input 675,968 tokens were cached and 217,308 were not, and it wrote 304,326 tokens, of which 253,633 were reasoning. Of the 7 published questions two ask again whether the limit of the mobile app was intended.

**Run 3** retired the old limit of 20 MB with a link to the new rule. It observed no priority finding. Then, with the results in this order:

- `bun run test:web` against its live server: 18 of 18 checks, one of them skipped because there was no priority finding.
- `demo:walk --verify` after a restart: 6 of 6.
- `demo:replay` without a key, and `--verify` against it: 6 of 6.

It cost about 0.73 USD by the balance of the provider. Of its input 957,568 tokens were cached and 478,222 were not, and it wrote 474,167 tokens, of which 396,300 were reasoning. Published questions still repeat each other: several of the 11 ask about the approval of the same web limit.

**Run 1** left the old limit of 20 MB active after the rule had changed to 50 MB. Both searches of Dream had found the old rule, at rank 14 and 15, but Dream showed the model only the first eight records, and those were inferences and answers about the same conflict. `84881f1` puts records of the same kind first. Not observed were a priority finding and a Topic with enough published findings.

`bun run test:web` ran twice against the live server of run 1: 17 of 18 checks passed both times, one of them skipped because there was no priority finding. The failed check read the comment field before the page had cleared it. `6238929` lets the test wait.
