# Real corpus

Real merged pull requests of the public repository [langgenius/dify](https://github.com/langgenius/dify), one real team document and two simulated answers, run through the whole path. It shows what the system does with material that nobody here wrote. It is no benchmark and no acceptance gate, and nothing may be tuned against it.

It never mixes with the locked Gate 3 worlds or with the invented development scenario in `evals/development`. Every run has databases of its own.

## Where the inputs come from

**The listing and the diffs come from git, not from the REST API of GitHub**, which this environment refuses for that repository. `scripts/git-reader.ts` implements the same port `GitHubReader` over a local clone, so collection, delivery, extraction and everything after it are the real ones. Three things differ from the REST API:

- Dify merges by squash, so one commit on `main` is one pull request. Its number is the `(#N)` at the end of the subject.
- The revision is the squash commit on `main`, not the head of the branch, and the diff is that commit against its parent.
- Access checks, rate limits and pagination of GitHub are not exercised.

`selection.json` holds number, title, commit, time, size and the hash of each diff. The diffs are not copied into this repository. No author is recorded.

## How the pull requests are chosen

This rule was written before any model saw one of them. Titles and changed paths in the area were read to choose the area and the window. `bun scripts/corpus.ts select` applies it:

1. One commit on `main` of the snapshot `94a84cd49` whose subject has the type `feat`, `fix` or `perf` and ends with `(#N)`. If a pull request landed twice, the last one counts.
2. Merged from 2026-10-27 up to the snapshot of 2026-12-21, which is all that the clone holds.
3. It changes at least one file, other than a test, that handles uploads or files: see `UPLOAD_PATHS` in `scripts/corpus.ts`. One area makes real relations between the pull requests possible.
4. 2 to 25 changed files and 20 to 800 changed lines, in a diff of at most 80 KB.
5. Not used by an evaluation of the Providers already (`evals/provider-dify`).
6. The 15 that were merged last. If fewer than 10 are left, the run is reported as smaller than its target.

**One amendment, before any model call.** The first version of the rule began on 2026-11-24 and left 7 pull requests, fewer than the target of 10 to 20. Only the start of the window was changed. The first version stands in the history of this file.

## The background document

`openspec/architecture/external-services-and-contracts.md` of the same repository at commit `fa3405425`, the whole file, byte for byte. It is the team's own statement of rules for its backend, each with a reason, and it is marked as guidance. It was chosen because its rules on outbound calls, relayed errors, described schemas and generated files can bear on file handling. It landed on 2026-12-13, so a pull request that merged before cannot have followed it.

## The answers

A script resolves one or two of the published Tickets. **Every answer is simulated.** Nobody at Dify was asked, and no answer says what Dify decided.

## Two results, kept apart

1. **The intake** of all ten pull requests and the document. It ran once, before the other parts of the sprint were joined. `src/modules/ingestion` reads documents and pull requests in the same way on the integrated build, so it was not paid for again.
2. **The investigation** of three of them, on the integrated build and in a database of its own. **The other seven were not investigated**, and nothing is claimed about them.

## Limits of the investigation, written down before it started

The intake gave 687 Beliefs, 22 to 102 per pull request and 114 for the document. Each is a Seed for both roles, so all of it would take about 1,370 starts. A first plan of 450 starts was dropped before it ran: on the development demo one start cost about 30,000 tokens with its reviews, which is far above the budget.

**Which pull requests.** The document has rules on calls to other services: relay what they refuse, and give every outbound call a deadline and an end. Of the ten selected pull requests, those whose title and changed paths are about that, without looking at what was extracted from them for this choice. Pull requests that only regenerate API descriptions are left out, although two other rules name such files, because they would double the cost.

| Order | Pull request | Why, from title and paths |
|---|---|---|
| 1 | 44273, apply media limits to remote upload preflight | `remote_file_service.py`: requests to a remote host |
| 2 | 47241, show the server's message in upload and billing error fallbacks | What a user sees of a refusal |
| 3 | 48215, negotiate identity encoding for bounded remote file reads | `ssrf_proxy.py`, `remote_file_service.py`: the same service as the first |

They are admitted in the order in which they were merged, and the document last. New evidence is investigated in the order of its admission, so the pull requests come first and whole, while the document can already be found by search. Some extracted claims of these pull requests had been seen before, while the early intake was checked.

**The answer comes in between.** After the first pull requests, simulated people answer one or two published Tickets. The rest is investigated after that, so that a later judgment can use the answer or not.

| Setting | Default | Here | Why |
|---|---|---|---|
| Seeds that may start | 200 per hour | first 20, then a limit from the measured cost | The whole investigation has to stay under 5 million tokens |
| Of these, inferences | 80 | a third | As the default, in proportion. New evidence goes first |
| Quiet window | 10 minutes | 2 minutes, really waited | All sources are admitted already, so nothing can arrive in it |
| Roles, unit size, calls, tokens, concurrency, model | | the defaults | |

Seeds that the limit holds back are reported as waiting. A pull request that was not investigated says nothing about whether it holds a conflict.

# Results

**The investigation is partial. It is paused by the owner's budget, and it did not fail.** At 07:26:42 UTC on 2026-12-25 the model provider refused further calls because the account was out of credit (HTTP 402). Dispatch halted with that reason, the interrupted task went back to pending, and both waiting questions are kept. The account has credit again, but the owner limits what is spent, so the run waits in its database until the owner releases it. Until then no question was reviewed, nothing was published and no answer was given, so **publication, evidence of Tickets, reuse of an answer, Topics and Dream are not shown on real material.**

## 1. The intake of ten pull requests and the document

Complete. `intake/` holds every extracted claim and the usage.

| | |
|---|---|
| Admitted, failed | 11, 0 |
| Beliefs | 687: 114 asserted from the document, 573 observed from the pull requests |
| Per pull request | 48763: 47, 48480: 46, 48442: 75, 48373: 102, 48215: 70, 47241: 56, 47067: 55, 46505: 67, 45885: 22, 44273: 33 |
| About tests | 279 of 687 (41%), counted by the words test, assert, mock, fixture or spec in the claim |
| Calls, known tokens, calls with unknown tokens | 14 (3 of them repairs), 522,049, 0 |
| Duration | 566 seconds |

## 2. The investigation of three pull requests, as far as it went

Runtime `41eb898`, `deepseek-flash`. `investigation/` holds claims, questions, Seeds and usage.

The three pull requests and the document were read again into a database of their own, since extraction is part of what is measured. The same inputs gave other counts than in the first intake: 39, 53 and 65 Beliefs instead of 33, 56 and 70, and 138 instead of 114 for the document. All 4 were admitted, in 447 seconds, 5 calls and 171,887 tokens.

| Seeds as new evidence | Started | Waiting |
|---|---|---|
| 44273, 39 Beliefs in both roles | 78 | 0 |
| 47241, 53 Beliefs in both roles | 106 | 0 |
| 48215, 65 Beliefs in both roles | 0 | 130 |
| Document, 138 Beliefs in both roles | 0 | 276 |

| | |
|---|---|
| Judged | 174 of the 184 started: 173 covered, 1 unresolved. The other 10 are the interrupted task |
| Questions | 2, one from each role, both waiting. Nothing published or suppressed |
| Inferences | 3 |
| Model calls | 77. 5 failed: 2 connections, 2 answers that were cut off, 1 refused for lack of credit |
| Known tokens | 1,096,362, and 3 calls with unknown tokens |
| Duration | 752 seconds in two steps |
| **Measured cost** | 4,800 tokens per start for the first 20, about 6,000 over all 184. No review is in it yet. Demo run 1 cost about 21,000 per start with its reviews |

## Assessment so far

Read against the real code at the commits of the pull requests. One reader, not blind.

**Restraint.** 170 of 174 judgments raised neither a question nor an inference. The dozen that were read say that a line of a diff agrees with its test, which is true and of little use.

**Both questions ask the same thing:** whether `createHttpError` returns an `ORPCError`, on which the changed error helper of 47241 depends. Their premises are right, and the text says that the helper was not read. But the answer stands in `web/service/http-error.ts`: it does. A look into the code answers it, no person has to, and no gap between a rule and the code is involved. Neither should be published. The review has not decided yet.

**A likely miss, and it matters more.** Rule DIFY-EXT-03 of the document says that the web "falls back to a generic message for a code it does not know". Pull request 47241 does the opposite for upload and billing: for such a code it now shows the message of the server. That is the kind of gap this system exists for, and no judgment names it. The rule is younger than the pull request, so a person would have to say which one holds.

Why it was missed, from the trace:

- **The search hardly ever reaches the document.** Of 538 searches 11 returned a Belief of it, 14 hits among 5,475. A pull request brings dozens of Beliefs with nearly the same words, and they fill the ten places of a search. The same effect kept Dream from an old rule in the demo.
- **Seeing it was not enough.** One task of the Investigator opened that very claim and two other tasks opened neighbouring ones. None of the 174 judgments names a Belief of the document as a premise.

The document's own Seeds have not started. They look from the rule to the code and may still find it. This was one observation on two pull requests and is no rate.
