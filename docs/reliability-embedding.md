# Embedding migration report

What happens to an installation when its embedding model changes, measured on 2026-12-29. It is one part of the [reliability audit](reliability-audit.md), whose [matrix](reliability-matrix.md) has every scenario (F-01 to F-18). [Model platform](model-platform.md) tells an Admin how to change the model.

**In short.** A change of the model touches no canonical record and repeats no paid work of the Providers, the Investigator, the Skeptic or Dream. The earlier index answers until the new one is complete. A crash at any tested point ends with one complete index. Six defects were found and fixed. One cost remains: a restart before the snapshot is stored embeds it from the beginning.

**What this does not show.** Every provider here is simulated: it answers from this machine with vectors made from the text. No real provider, key or price was involved, and the quality of the search was not judged. PostgreSQL, pgvector, the server code and the killed processes are real.

## Guarantees

With simulated providers, and real databases and processes.

| Guarantee | Verified | Scenario |
|---|---|---|
| A change preserves canonical Beliefs | Yes | F-01 |
| Historical sources stay intact | Yes | F-01 |
| Historical Judgments stay intact | Yes | F-01 |
| Historical Tickets stay intact | Yes | F-01 |
| A rebuild needs no generative work | Yes | F-01 |
| The earlier index stays available where its model does | Yes | F-04, F-09, F-16 |
| New commits are replayed | Yes | F-04 |
| Mixed spaces give no result that looks valid | Yes. An alias that a provider changes behind its name cannot be noticed | F-01, F-02, F-14 |
| An invalid answer activates no index | Yes | F-11 |
| Changes of the settings during a migration are safe | Yes | F-12, F-13 |
| An interrupted migration recovers | Yes | F-05, F-06 |
| A pause stays effective | Yes | F-15 |
| Repeated work is understood and documented | Yes, up to the whole snapshot after a restart | F-06, F-16 |
| The way back is predictable | Yes, it is one more build | F-01, F-12 |
| The dimensions work with pgvector | Yes, 384, 1536, 3072 and 4096 | F-01, F-16 |
| Obsolete indexes are cleaned up safely | Partly. One that was stored and never activated stays until the next switch or `rebuild-memory` | F-05, F-12 |

## How a migration works

1. An Admin chooses another model. The next search and the next sync read that choice.
2. If the model charges and nobody allowed paid work yet, nothing is sent. The earlier index stays.
3. Sync reads a snapshot of all Beliefs, embeds it in pages, and stores it as a new generation in parts of 200 documents. Its checkpoint is written with the last part.
4. It replays the commits that came after the snapshot.
5. One transaction makes the new generation the active one and deletes the others.

A vector is compared only with vectors of its own space. A space is the provider, a digest of its address, the model and the dimensions. The model on this server also has its revision, pooling, normalization and prefixes.

## Transitions

| From | To | Result |
|---|---|---|
| 384 | 1536, 3072, 4096 | Complete |
| 1536 | 3072 | Complete |
| 3072 | 384 | Complete |
| 4096 | 384 | Complete |
| 1536 | 1536 of another model | A new index, no vector of the first is used |
| any | the same model again | No request, no new index |
| On this server | Paid | Waits for the permission, then complete |
| Paid | On this server | Complete, also while paid work is paused |

The canonical data had observed, asserted and inferred Beliefs, a replacement, a retirement, shared sources, a Judgment and a Ticket with feedback. Every Core table except those of the administration was equal, row by row, before and after.

What makes a new index: another provider, address, model or dimension. What does not: another key, label, spelling of the same address or number of concurrent calls. A new address gets no key of the earlier one without a confirmation.

## Availability

| Situation | Search by words | Search by meaning |
|---|---|---|
| The new index is built, the earlier model works | Full | Full, from the earlier index |
| The new index is built, the earlier model fails | Full | Not available, and the answer says so (`partial`) |
| The key of the only model was removed | Up to the last indexed commit | Not available, and the answer says so |

A search by meaning alone is never answered by words instead. In the measurements below every search during a migration was answered in full.

## Interruptions

A real process was killed with SIGKILL at each of these points, and another one was started after it.

| Killed | Lost | The next process |
|---|---|---|
| After the snapshot was read | Nothing | Starts the build |
| While a request was on its way | All vectors so far | Embeds everything again |
| After all vectors arrived, or while they were stored | All vectors | Removes the part that was stored, embeds everything again |
| Once the snapshot was stored | Nothing | Continues with the replay |
| During a replay step | The vectors of that step | Repeats that step |
| After a replay step | Nothing | Continues |
| During the switch | Nothing | Switches |
| After the switch | Nothing | Nothing to do |

Three kinds of progress must not be confused:

- **In memory**: vectors that were embedded and not stored yet. They survive a failure of the provider or the database and a pause. They do not survive the process.
- **Durable**: a stored snapshot and each replayed commit.
- **Started again**: a snapshot that was not stored completely.

## Several changes

`A→B→A`, `A→B→C` and `A→B→C→B` during a build, and `A→B→A` after the switch, all end with the last choice. An obsolete build stops before its next page and is never activated. A process that decides too late to switch leaves the newer index alone.

## Failures of the provider

A refused key, no balance, an unknown model, a refused request, 429, 503, and nine kinds of wrong answers (wrong length, empty list, too few vectors, wrong order, null, infinite, an empty vector, no list, another model) built no index. No key or content was in the error. The earlier index went on.

| | Before | Now |
|---|---|---|
| Requests in 3 minutes to a provider that answers 429 | 181 | 6 to 9 |
| Texts sent for 40 Beliefs if three writes to the database fail | 120 | 40 |
| Useless requests to a dead earlier provider, 200 Beliefs | 24 | At most 3 |
| A request that is never answered | Ends after about six minutes | Ends after 60 s |

## Measurements

`bun run measure:embedding`, one run, on a shared machine with 4 CPUs and 15 GB of memory, Bun 1.4.5, PostgreSQL 18.4 and pgvector 0.8.3. The provider answers at once, so **the time of a real provider comes on top**. The price of 0.10 US dollars for a million tokens is made up for this test, and tokens are counted as four characters each.

| Beliefs | Dimensions | Seconds | Requests | Repeated texts | Cost at the test price | Peak memory | Storage before → peak → after | Searches in full | Median search |
|---|---|---|---|---|---|---|---|---|---|
| 50 | 384 → 1536 | 0.6 | 2 | 0 | $0.0001 | 132 MB | 0 → 0 → 1 MB | 5 of 5 | 61 ms |
| 50 | 1536 → 3072 | 0.7 | 2 | 0 | $0.0001 | 151 MB | 0 → 1 → 1 MB | 7 of 7 | 41 ms |
| 50 | 3072 → 4096 | 0.8 | 2 | 0 | $0.0001 | 160 MB | 1 → 1 → 2 MB | 8 of 8 | 43 ms |
| 50 | 4096 → 384 | 0.4 | 2 | 0 | $0.0001 | 151 MB | 1 → 1 → 1 MB | 6 of 6 | 34 ms |
| 1,000 | 384 → 1536 | 2.1 | 32 | 0 | $0.0027 | 227 MB | 2 → 11 → 11 MB | 18 of 18 | 74 ms |
| 1,000 | 1536 → 3072 | 3.2 | 32 | 0 | $0.0027 | 321 MB | 9 → 23 → 23 MB | 24 of 24 | 76 ms |
| 1,000 | 3072 → 4096 | 4.2 | 32 | 0 | $0.0027 | 369 MB | 15 → 33 → 33 MB | 20 of 20 | 87 ms |
| 1,000 | 4096 → 384 | 1 | 32 | 0 | $0.0027 | 195 MB | 19 → 21 → 21 MB | 2 of 2 | 552 ms |
| 10,000 | 384 → 1536 | 20.6 | 313 | 0 | $0.0279 | 485 MB | 22 → 109 → 109 MB | 36 of 36 | 499 ms |
| 10,000 | 1536 → 3072 | 31.9 | 313 | 0 | $0.0279 | 823 MB | 87 → 230 → 230 MB | 36 of 36 | 613 ms |
| 10,000 | 3072 → 4096 | 33.7 | 313 | 0 | $0.0279 | 1036 MB | 149 → 325 → 325 MB | 61 of 61 | 481 ms |
| 10,000 | 4096 → 384 | 6.3 | 313 | 0 | $0.0279 | 300 MB | 190 → 213 → 213 MB | 11 of 11 | 566 ms |

- **Two indexes at once** need the sum of both. The space of the deleted one is free for PostgreSQL to use again, and the file does not shrink by itself.
- **Slower searches.** With 10,000 Beliefs a search took about half a second while the index was built. This was not compared with a server at rest.
- **Peak memory** is that of the process that builds, which holds all vectors until they are stored. It grows with the number of Beliefs times the dimensions: 1 GB for 10,000 with 4096.

**Killed after half of the requests:**

| Beliefs | Texts paid for twice | Texts of the next run |
|---|---|---|
| 50 | 32 | 50 |
| 1,000 | 512 | 1,000 |
| 10,000 | 5,024 | 10,000 |

## Limitations

- **A restart before the snapshot is stored pays for it again.** Storing each page would avoid it, at the price of a state between "nothing" and "complete" that every reader and the cleanup must know. At the test price a whole index of 10,000 Beliefs costs 3 cents, so it was not built. It is worth another look for much larger Spaces.
- **Several servers** each build an index of their own at the same time and each pay. One of them stays.
- **While the new index is built**, a new Belief is embedded by both models.
- **Provider aliases.** If a provider replaces the weights behind an unchanged name, nothing here can notice it. Run `rebuild-memory` if you know of it.
- **An abandoned index** that was stored but never activated stays in the database until the next switch or `rebuild-memory`.
- **One text that a model always refuses** stops the index at that Belief. Search says how far the index is. Another model, or a repaired provider, goes on from there.
- **Accounting.** Requests of the index are in no usage statistic. Whether the provider charges for a request whose answer was lost cannot be known here.
- **Exposure.** A new external provider gets the text of every Belief once paid work is allowed, without another question.

## What an operator does

| Situation | Action | Extra cost |
|---|---|---|
| Change the model | Settings, Models. Nothing else | The whole index once |
| Go back | Choose the earlier model. Its index is built again | The whole index once |
| Provider is down or has no balance | Repair it, or choose another one. It goes on by itself within a minute, or five after a refused key | None |
| Stop the cost now | Pause paid calls. Vectors so far are kept while the server runs | None |
| Be sure about the index | `docker compose run --rm app beliefloop rebuild-memory` | The whole index once |
| See the progress | `GET /api/runtime/diagnostics` has the commits each index is behind | None |
