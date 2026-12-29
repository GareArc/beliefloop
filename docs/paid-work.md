# What costs money, and how to limit it

A running server with a model calls it on its own, once an Admin has [started paid work](model-platform.md#a-model-that-is-ready-is-no-permission-to-pay) or the operator has put a key into the environment of a new installation. This page lists every place, its default limits and the switches for development. An Admin changes most of the limits with `updateRuntimeSettings`. The defaults stand in [options.ts](../backend/src/composition/options.ts). Clusters are computed locally and cost nothing, and so are embeddings unless an Admin chooses [another model for the search](model-platform.md#the-model-for-the-search).

## Switches

| Switch | Effect |
|---|---|
| **Pause**, `POST /api/runtime/paid-calls/pause` | No paid model call starts any more once it answered: not for a document, a pull request, a conclusion, an investigation, a review, a retry, a command, a question to the assistant, nor the next call of a job that runs. Calls that are on their way finish. It holds for every process on the database and outlasts a restart, and neither a new key nor other settings end it. Everything waits and uses up no attempt. `…/resume` goes on |
| No model key | No call at all. The server starts, and documents, pull requests, conclusions and Seeds wait. After the first key is stored they go on waiting, with the reason `waiting_for_start`, until an Admin resumes paid calls |
| Settings of the runtime, `PUT /api/settings/runtime` | Each kind of background work on or off, how often, and the hard limits of calls, without a restart |
| `BACKGROUND_WORK=off` | The server only reads what comes in: documents, pull requests and conclusions. Nothing looks for findings, nothing is reviewed and Dream does not run |
| `BACKGROUND_WORK=reduced` | Only the Investigator takes new Seeds, at most 20 per hour and 5 of them from inferences. No discovery by the Skeptic, no exploration, no random sample of Dream. Questions still get their final review, and new guidance is still checked |
| `BACKGROUND_WORK=full` | The default |
| Turn off continuous sync, the same `PATCH` with `{"continuousSync": false}` or in Data sources | Later merges are not read. Imports that a person asked for go on |
| Disable a repository, `PATCH /api/integrations/github/repositories/:owner/:name` with `{"enabled": false}` or `bun run start sources disable <owner/name>` | Sync and imports of it are paused, also what was asked for before. An attempt that runs still ends. Importing one pull request by its address after that reads this one |

Set `BACKGROUND_WORK` in the shell or in `.env`, for Compose and, in `backend/`, `bun run start` and `bun run demo:start`. `GET /api/status` says which one runs, and the log has `background_work_limited` when it is not `full`. `BACKGROUND_WORK` is the upper bound of the operator, and the settings can only allow less. For work on screens you need no key: use `bun run dev:fixtures` or `bun run demo:replay`.

With `off` you can still do single steps by hand: `bun run start investigate`, `bun run start drain` and `bun run start maintain`. A drain works off everything that waits, so choose `reduced` with it. What waited while the setting was `off` starts with the next start on `full` or `reduced`, within the hourly allowance. What was dispatched under `reduced` is not offered to the Skeptic later.

## Every paid operation

"Calls" counts requests to the model, with repairs and transport retries. All of them are hard limits.

| Operation | When | Default limit | Reduce or stop it |
|---|---|---|---|
| Extraction of a document version | After an upload | 4 calls per attempt, 3 attempts. Usually one call | Do not upload. A preview is free |
| Extraction of a pull request | Every 5 minutes the server asks GitHub for newly merged ones in each enabled repository. A backfill can bring many at once, and importing one by its address brings that one. A preview is free | 4 calls per attempt, 3 attempts | Disable the repository, turn off its continuous sync, choose a short period for the backfill |
| Extraction of a conclusion | After a resolution. Comments cost nothing | 4 calls per attempt, 3 attempts | Do not resolve |
| Investigation of new Beliefs | At most 30 seconds after they were admitted, in units of up to 10 Seeds | 10 calls per unit in all attempts together. 200 Seeds per hour for both roles together, 80 of them for inferences and exploration | `off`, `reduced` |
| Discovery by the Skeptic | For the same Seeds, as a second pass that counts against the same allowance | 8 calls per unit | `off`, `reduced` |
| Exploration | Every 6 hours, 5 Active Beliefs, by both roles | As above, and from the share for inferences | `off`, `reduced` |
| Final review of a question | 10 minutes after the question. Its first call compares the question with open findings that share evidence | 6 calls per review, 3 reviews per question | `off` |
| Dream, new guidance | Every minute it looks for new versions of documents marked as guidance and checks what they brought in | 4 calls per Belief, 10 checks per minute | `off`, or do not mark the document |
| Dream, random sample | 5 Active Beliefs in every period of 6 hours. The first server start in a period does it at once | 4 calls per check | `off`, `reduced` |
| Dream, inferences on a retired Belief | After a retirement | 4 calls per check, 5 checks per retirement | `off` |
| An answer of the assistant | When a member asks. Every member may, and **no hourly limit** holds for it | 8 calls and 2 minutes per answer. 2 answers of one member at once | Pause paid calls, or choose a cheaper model for the role `assistant` |
| Index and search with a remote embedding. **Not by default** | Once for the text of every Belief after the model or its address changed, then for each new Belief and each search | No limit of calls for the index, and its calls are in no usage statistic, because only runs are recorded. A search of a role counts against the calls of its run | Keep the model on this server, or pause paid calls |

- **Topics** cost no call of their own. A role suggests them in the answer that asks the question.
- **Retries.** An investigation, a review and a check of Dream share their calls between all attempts. A failed extraction starts again with its 4 calls, also when somebody presses "Try again".
- **Tokens** are a soft limit: 500,000 for an extraction, 60,000 for a unit, 40,000 for a review and for a check of Dream, 80,000 for an answer of the assistant. The last call can pass it.
- A refused key or an unknown model stops the work, and the tasks wait. It goes on when an Admin changes the model, the address or the key of that role, and never against a pause. A price or a setting of another role changes nothing. The same holds for an account without credit: once it has some, store the key again, or restart.
- **Another model** for a role costs what that provider asks. The limits count calls and tokens, also if a [price](#what-it-comes-to) is known.
- A test of a provider and a look at its models ask for lists only and cost nothing. Neither does storing a key or choosing a model.

## What it comes to

The hourly allowance bounds the investigations and not the whole bill: at 10 Seeds per unit it allows about 200 calls per hour. Seeds that arrive one by one cost more per Seed. The [demo run](../backend/evals/demo/README.md#runs-with-real-models), one story with a document in two versions and two pull requests, took 255 calls and about 0.73 USD in one run, and 163 calls and 0.21 USD in a later one. `runs[].usage` of `GET /api/judgments/:operationId` shows the calls and tokens of an analysis by model. `GET /api/settings/models/usage` gives an Admin the totals by model and role for up to 31 days. It leaves out the private reviews and says so.

`GET /api/analytics/usage` splits the same calls by time, role, model, profile, task and source. Work that several sources caused is told as shared and never divided. A cost is an estimate and no bill. It exists only for a model with a known price: the one that an Admin entered with `PATCH /api/settings/models/prices`, or else the one that the provider named when the model was chosen. It is computed once, when the call is made. A later price changes no earlier estimate. Without a price or without reported tokens the cost is unknown, and a model that runs on the server costs 0. No limit depends on a price.

Paid commands that a person starts, such as the evaluations, `demo:walk` and `smoke:generation`, are marked in [AGENTS.md](../AGENTS.md#build-and-verify).
