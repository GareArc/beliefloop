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

## Limits, written down before the first investigation

The intake gave 687 Beliefs, 22 to 102 per pull request and 114 for the document. Each one is a Seed for both roles, so all of it would take about 1,370 starts. That is more than the budget of this run, and about seven hours at the default allowance. So the run is cut short on purpose, with settings that exist already and without a change of the code:

| Setting | Default | Here | Why |
|---|---|---|---|
| Seeds that may start in the period | 200 per hour | 450 in one day, then up to 600 after the answers | Covers the document and the first three pull requests in both roles, and leaves some for what comes after an answer |
| Of these, inferences | 80 | a third | As the default, in proportion |
| Quiet window | 10 minutes | 2 minutes, really waited | All sources are admitted already, so nothing can arrive in it |
| Roles, unit size, calls, tokens, concurrency, model | | the defaults | |

New evidence starts before inferences and in the order in which it was admitted, so what the limit holds back are the later pull requests and most inferences. They are reported as waiting. A pull request that was not investigated says nothing about whether it holds a conflict.

The intake ran once, before the other parts of the sprint were integrated. Its database is used again on the integrated build only if `src/modules/ingestion` is the same there. The report names both builds.
