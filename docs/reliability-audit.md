# Backend reliability audit

Whether accepted data, unfinished work and derived data survive failures. Done on 2026-12-29 against `663bb28`. Every scenario is in the [matrix](reliability-matrix.md), and the change of the embedding model has a [report of its own](reliability-embedding.md).

## 1. Summary

- **Canonical data held.** No tested failure lost or damaged an accepted source, a Belief, a Judgment, a Ticket or feedback. There was no P0.
- **Derived data and running costs did not always hold.** Of the 14 defects that were confirmed, seven are P1. Six of those concern the search index: a failed write paid for the whole index again on every try, and an index of another history could hide Beliefs. The seventh let Dream give up a check for good.
- **All 14 are fixed**, each with a test that fails on the original code. Section 8 has the limits of two of them.
- **Nothing public changed**: no contract, API, schema, migration, setting or frontend file.
- **Some questions need a person**, see section 17.

| | Scenarios |
|---|---|
| PASS | 152 |
| FIXED | 14 |
| PARTIAL | 9 |
| DESIGN DECISION | 9 |
| BLOCKED, NOT APPLICABLE | 0 |

This does not show that the server is ready for production. No real model, provider or GitHub was called, and nothing ran for days.

## 2. Baseline and environment

Bun 1.4.5, PostgreSQL 18.4, pgvector 0.8.3, pg_trgm 1.6, drizzle-orm 0.45.4, ai 7.1.15, TypeScript 7.1.2. One machine with 4 CPUs and 15 GB of memory. One baseline migration for each of the two databases, both unchanged.

| Check | On `663bb28` | After the audit |
|---|---|---|
| `bun run test` | 2458 pass | 2461 pass |
| `bun run test:sources` | 95 pass | 95 pass |
| `bun run test:integration` | 1244 pass | 1336 pass |
| `bun run typecheck`, `build`, `docs:api --check` | Pass | Pass |
| `check_docs.py`, `check_boundaries.py` | Pass | Pass |
| `scripts/smoke-compose.sh` | Not run | Pass |
| Restore from a backup, as [documented](deployment.md), on the Compose stack | Not documented | Every step works |

Nothing failed and nothing was skipped before the audit, so none of the defects was known to a test.

## 3. What is stored where

| State | Owner | Stored | Recovered by |
|---|---|---|---|
| Sources, Beliefs, commits, retirements | Lifecycle | Core, one transaction per operation ID | The same operation ID gives the stored commit |
| Runs, model calls, Judgments, decisions | Trace | Core, each event as it happens | A retry reads the recorded Judgment or decision |
| Tasks and the cursor of news | Dispatch | Core, a claim with a lease of about 190 s | The next poll after the lease |
| Documents, pull requests, listings | Sources | Core, a claim of 2 min that is renewed | The next poll after the lease |
| Tickets, comments, conclusions | Interaction | Core, a conclusion with a frozen snapshot and a claim of 1 min | The next poll after the lease |
| Notifications | Notifications | Core, one for each key | The next tick |
| Settings, keys, pause | Settings | Core, with a version | Read before each use |
| Search index | Memory | Its own database, generations with a checkpoint | Replay of the Commit Log, or a rebuild from Core |
| Clusters | Memory | In memory | Computed again after a start |

**Projections.** There are two. *Hybrid* is the index for search by words and by meaning. *Cluster* groups what Hybrid holds. Both read Core and never write to it.

| | Hybrid | Cluster |
|---|---|---|
| Source of truth | Commit Log and snapshots of Core | The active index |
| Checkpoint | In the transaction of the documents | Published with the result |
| Order | By watermark, no gap | Not applicable, always whole |
| Repeated input | Changes nothing | Not applicable |
| Outside | The embedding model | None |

## 4. Transactions and failure boundaries

| Work | Steps | Killed before the commit | Killed after it |
|---|---|---|---|
| Document, pull request | Accepted → claimed → model → commit → settled | The model is asked again | Found by its operation ID, no model |
| Listing of GitHub | Page stored with the cursor or the next page | Sync starts at page 1, backfill at its page | Goes on |
| Investigation | Claimed → model → Judgment → commit → candidates → settled | Asked again only if no Judgment was recorded | Goes on from the last step |
| Review | Claimed → model → decision → Ticket → settled | As above | One Ticket for each candidate |
| Dream | Model → recorded change → retirement → outcome → dependents → acknowledged | Asked again only if no change was recorded | Goes on from the last step |
| Conclusion | Stored with its snapshot → claimed → model → commit → settled | The model is asked again | Found by its operation ID |
| Index | Embedded → documents and checkpoint | Embedded again | Goes on at the checkpoint |
| Change of the model | Snapshot in parts → checkpoint → replay → switch | Embedded again until the snapshot is stored | Goes on |

## 5. The matrix

[184 scenarios](reliability-matrix.md) with the failure, what must hold, the behavior before and now, the test and its limits.

## 6. Findings

| ID | Severity | Before | Now |
|---|---|---|---|
| F-07 | P1 | A failed write of the index threw away the paid vectors. 40 Beliefs and three failed writes: 120 texts sent, and the next try came each second | 40 texts |
| F-08 | P1 | The whole index was stored in one transaction with a limit of 30 s. 10,000 Beliefs with 4096 dimensions took 15 s | Parts of 200 |
| F-09 | P1 | A dead earlier provider was asked for every page while its successor was built: 24 requests, 12.5 s for 200 Beliefs | At most 3 requests |
| F-10 | P1 | An embedding request without an answer held the index until Bun gave it up, after 352 s in the test | 60 s |
| E-11 | P1 | A provider that is down was asked every second without end: 181 requests in 3 minutes | 6 to 9 |
| E-12 | P1 | After Core was restored from a backup, new Beliefs could be missing from search for good, with the status `ready` | Noticed and rebuilt |
| C-22 | P1 | If two processes decided one check of Dream and one died, the check was given up for good | The first decision counts |
| F-13 | P2 | A build that lost the race for the switch stopped the index of its process for five minutes | Goes on |
| A-08 | P2 | A Memory database that fell silent kept the whole server from starting | Core starts after 30 s |
| A-14 | P2 | A stop took 36 s if the database was silent, longer than Docker waits | Below 20 s |
| A-23 | P2 | A failed migration showed its statement and not the reason | The SQLSTATE |
| B-18 | P2 | Work of a dead process was shown as in progress during a pause, and its retry was refused | Shown as waiting, can be retried |
| B-24 | P2 | An empty page in the listing of GitHub stopped every sync and the backfill | The next page is read |
| C-32 | P2 | A model that needs more than six minutes for an answer lost it | The run has the only limit |

## 7. Root causes

The matrix has the cause of each. They come from four patterns:

- **A wait without a limit** (F-10, A-08, A-14), or a hidden one of the runtime or the database (F-08, C-32).
- **A retry that ignores what the last one cost** (F-07, F-09, E-11).
- **A number or a flag taken for proof**: a checkpoint for a history (E-12), a claim for a living process (B-18), the last record for the decision (C-22).
- **An edge case that was read as an error or not at all** (F-13, B-24, A-23).

## 8. Evidence

The finished tests were run once more with the source of `663bb28`: 194 pass and 18 fail, and the 18 cover all 14 defects. With the fixes all pass. Three tests came later, for two faults that the review found in the fixes themselves: a cleanup could delete an index that another process had just finished, and vectors that another process was quicker to store stayed in memory. They failed before their correction too. The *before* column of the matrix quotes what each showed. Two have weaker evidence:

- **F-08**: the limit was not exceeded. The time was measured up to 10,000 Beliefs, and from it about 20,000 would fail. The test shows that the index is stored in parts.
- **C-32**: the wait of six minutes was run once by hand, before and after. The test checks only the option of the request.

The kept tests kill real processes with SIGKILL and use a real PostgreSQL. Models, GitHub and embedding providers are simulated.

## 9. Regression tests

In `backend/tests/integration/`:

| File | What |
|---|---|
| `reliability-lifecycle.test.ts` | The whole server: killed with all kinds of work, without its databases, with a silent Memory |
| `reliability-administration.test.ts` | Changes of an Admin that lose the connection |
| `reliability-intake.test.ts`, `reliability-feedback.test.ts` | Documents, pull requests, conclusions, answers |
| `reliability-investigation.test.ts`, `reliability-maintenance.test.ts` | Investigation, review and Dream, killed at each write |
| `reliability-paid-calls.test.ts`, `reliability-silent-vendor.test.ts` | Permission to pay, and providers that never answer |
| `reliability-projections.test.ts` | The index: lost connections, rebuild, restored Core |
| `reliability-embedding.test.ts`, `…-recovery`, `…-local` | A change of the embedding model |

They run with `bun run test:integration` and in CI. `bun run measure:embedding` takes some minutes and is run by hand. The tests create databases with random names on the test server and drop them, so they cannot reach another one. No test needs a key, and the server has no switch or endpoint that injects a failure.

## 10. Recovery of the index

It recovers by itself from an outage, a kill and a restored Core. A Memory database that was dropped is created and built again **by the next start**, so restart the app then. A running server keeps on without search until that. To be certain, or after pointing the server at another Core:

1. `docker compose stop app`
2. `docker compose run --rm app beliefloop rebuild-memory`
3. `docker compose up --wait`
4. `GET /api/runtime/diagnostics`: each index has `behind: 0`.

Core is only read. Every Belief is embedded again, which costs money only with a remote model. An index that was rebuilt gave the same coverage, states, sources, answers, neighbors and clusters as one that grew.

## 11. Change of the embedding, and the way back

Choose the model in Settings, Models. To go back, choose the earlier one. Both build a new index while the earlier one answers. [The report](reliability-embedding.md#what-an-operator-does) has the cases.

## 12. Recovery of work

Nothing has to be done after a crash but a start. A stop gives claims back at once. A killed process leaves them, and they are taken over after the lease: documents and pull requests after 2 minutes, conclusions after 1, investigations after about 3.

**Several processes** on one database are safe: a claim has one owner, and one that lost it can write nothing. They are not coordinated in what they pay for. Each builds an index of its own, both can pay for one check of Dream, and the limit of concurrent calls holds for each process.

## 13. Repeated work and cost

| Guarantee | Holds |
|---|---|
| A committed effect happens once | Yes, by operation ID or key |
| Work runs at least once | Yes, until its attempts are used up. Then a person decides |
| A model is asked once | **No.** A call that was on its way at a crash is repeated |
| The provider charges once | **Unknown.** Only its bill can tell |
| The usage report is complete | **No.** An unfinished call has unknown tokens and no cost, never zero. Requests of the index are not recorded |
| No paid call without permission | Yes, in every tested case. A key in the environment of a new installation counts as permission, as [documented](model-platform.md#a-model-that-is-ready-is-no-permission-to-pay) |

## 14. Limitations and residual risks

- **An outage of the model provider of more than three minutes** uses up the attempts of everything that waits. Nothing is lost, but each item needs a retry by a person (B-35).
- **The app stays down after a crash**, because `compose.yaml` has no restart policy (A-44).
- **A silent Core database during a migration** holds the start without a log line (A-06).
- **One Belief that the embedding model always refuses** holds up the index behind it. Search says so (E-10).
- **A pull request can be passed over** if GitHub removes another one while a long listing is read. A backfill finds it (B-25).
- **A restored Core** is not noticed if the commit at the checkpoint only retired Beliefs from before the backup (E-12). The restore procedure ends with a rebuild for that reason.
- **Checks of Dream that were given up before this fix** stay given up. A new version of the document starts a new one.

## 15. Not verified

- Real providers, their limits, prices and bills, and the real GitHub.
- The real local embedding model during a change. The tests simulate it.
- PostgreSQL that is killed itself, a full disk, a failover or a clock that jumps.
- Long operation, and more than 10,000 Beliefs.
- A comment that is sent twice (B-38), read in the code only.

## 16. Operation

| What you see | What it means | What to do | Extra model cost |
|---|---|---|---|
| `startup_failed` with a SQLSTATE | Core is away or refuses the role | Correct it and start again | None |
| No log line after the start | Another process migrates, or Core is silent | Look in `pg_stat_activity` for `wait_event = 'advisory'` | None |
| `memory_unavailable`, or `/readyz` names `memory` | Core works, search does not | Bring Memory back. If it was dropped, or if this stays, restart the app | What is missing in the index |
| Paid calls are paused, reason first model | It waits for permission | Start paid work in Settings | All that waits |
| Waiting for a model | No usable key | Settings, Models | All that waits |
| A task runs for minutes after a crash | The claim of a dead process | Wait for the lease | At most the lost call |
| A task `failed` | Its attempts are used up | `GET /api/runtime/tasks?state=failed` names the reason and the retry | One more try. None if its commit exists |
| `behind` above 0 | The index lags | `GET /api/runtime` has the last failure. Repair the provider or choose another model | What is missing |
| Search is `partial` | Meaning is not available, or commits are missing | As above | As above |
| `background_work_not_stopped` | The stop left work behind | Nothing | At most the lost calls |
| `dispatch_halted`, category deployment | One role stands still | Correct the reason and restart | None |
| `maintenance_given_up` | A check of Dream failed for good | Add a new version of the document | One check |
| A pull request is missing | See B-25 and B-26 | Backfill from before its merge | One for each new one |

[Deployment](deployment.md) has backup and restore.

## 17. Open decisions

| ID | Question | Recommendation |
|---|---|---|
| B-35 | Should an outage of the provider use up attempts? | No. Pause the work, as a rate limit of GitHub does |
| A-44 | Should the container start again after a crash? | Yes, `restart: unless-stopped` |
| A-06 | Should the start say that it waits for a migration? | Yes, one log line. No limit |
| F-17 | Should requests of the index be in the usage report? | Yes, it needs a place outside of runs |
| F-18 | Should a new external provider need a confirmation before it gets all Beliefs? | A product decision |
| – | Should a key in the environment also wait for permission? | A product decision. Today it does not |
| B-38 | Should a comment have a key, so that it is stored once? | Later, it changes the contract |
| A-16, A-45, A-50 | Stop during the start, a role that halts after a database error, claims of dead processes | Leave as they are |
| – | Durable progress inside a snapshot | Not now. See the [report](reliability-embedding.md#limitations) |
