# Joint evaluation of Ingestion, the cognitive core and Memory

Runs the real path on one frozen corpus: Provider → Lifecycle → Commit Log → Memory database → search and optional capabilities → exact revision → source bytes. It measures retrieval before any Investigator exists. **It is a baseline, not a T10 result.**

`bun run eval:joint <step> --out <dir>` records what happened and judges nothing. `bun run score:joint` compares the records with labels that were written by hand before any query ran. An agent wrote the S-05 labels, and no reviewer has confirmed them. Only the scorer reads labels. They never reach a prompt, a Belief or a query.

| Step | Model calls | What it does |
|---|---|---|
| `freeze` | 9 or more, paid | Admits the [publishing-defaults](../publishing-defaults/README.md) inputs in a fixed order and one standalone Teach, syncs Memory, and writes `corpus.json` |
| `replay --corpus <corpus.json>` | none | Commits a preserved corpus through Lifecycle again. Use it to compare retrieval code on the same Beliefs. It is not evidence of live extraction. `--without S-04,human` leaves captures and their Beliefs out, and `--seed S-05` seeds from another capture |
| `query` | none | Queries A, B and C for every Belief of the seed capture, S-04 by default, through search, semantic search and lexical search, each limit as a call of its own. Reads every distinct hit back to its bytes |
| `clusters` | none | Expands every seed with clusters and neighbors, and one revision that the index does not hold |
| `combinations` | none | One caller that knows no capability by name, against six sets of capabilities and a test double |
| `rebuild` | none | Drops only the Memory database, rebuilds it from Core and compares Core, the indexed revisions and the results |
| `feedback` | 7 or fewer, paid | A confirmed answer after a disagreement, a retry, a changed replay, an uncertain reply, a Teach and a bare "Yes". The replies and Review IDs are the transitional Answer form of the present contract. M6 does not exist, so the IDs are fixtures |
| `drop` | none | Drops the databases of `<dir>` |

Queries: **A** is the claim, **B** is subject, aspect, claim and scope, **C** is subject, aspect and claim.

## Run it

```sh
docker compose up -d --wait db
export DEEPSEEK_API_KEY=…            # freeze and feedback only
bun run eval:joint freeze --out .joint
# Now write .joint/relevance.json, before any query. See below.
for step in query clusters combinations rebuild; do bun run eval:joint $step --out .joint; done
bun run score:joint --out .joint --labels .joint/relevance.json
bun run eval:joint feedback --out .joint
bun run eval:joint drop --out .joint
```

Without a key, start from a preserved corpus: `bun run eval:joint replay --corpus evals/joint/corpora/bedb3d7/corpus.json --out .joint`, then use the labels next to it.

A reduced replay measures the same retrieval on a corpus without some captures. It needs labels for its seeds. The scorer ignores labels of captures that were left out:

```sh
bun run eval:joint replay --corpus evals/joint/corpora/3b2dcee/corpus.json --without S-04,human --seed S-05 --out .joint
bun run eval:joint query --out .joint
bun run score:joint --out .joint --labels evals/joint/corpora/3b2dcee/relevance-S-05.json
```

S-04 and the statement `enterprise-restricted` (capture `human`) belong to the [held-out counterfactual group](../publishing-defaults/README.md#counterfactual-group-c6). Leave both out of any corpus that an Investigator reads before Gate 3.

## Labels

A label file names, for each Belief of the seed capture, the references that are `direct` evidence, `useful` context, `scoped` (relevant only with a caveat, such as a statement about regular publishing for a bulk import) and `misleading`. The first three count as relevant. Everything else is a same-source sibling or unrelated. The rules that the labels follow:

- A seed about the default or the fallback: the visibility rules of the shared contract (S-03) and the Enterprise default (S-02) are direct. The defaults of the other entry points (S-05, S-01) are useful. The person's statement is scoped.
- A seed about an argument: the statement that both editions publish through the service is direct. The same argument at the other entry points is useful. A look-alike argument of another call (S-06, S-08) is misleading.
- A seed about the loop, the call or the signature: the same statement is direct, and the matching calls or signatures of the other entry points are useful.

## How to read the scores

- **Recall** is averaged over seeds. The denominator is the number of labelled references (or their sources) of that seed.
- **raw** is what a caller gets. **excluded** drops the seed from the same call, so it can hold one candidate fewer. **matched** asks every method for one more, drops the seed and keeps k. Use matched to compare methods. Asking for one more also widens the pool that fusion draws from by two per channel.
- Lexical search returns only what reaches its threshold, so it can return fewer than k. The mean candidate counts are in the last column.

## Noise

A replay gives every Belief a new random ID, and equal scores are ordered by ID. Semantic recall repeats exactly. Lexical recall does too on both whole corpora, but two equal scores at the limit moved it by 0.04 on the reduced one. Fusion can swap tied candidates at the edge of the list, and one reference more or less moves its mean recall by up to 0.06. Over 7 and 9 replays of the two corpora that happened at every k, so treat smaller differences as noise and replay a few times before you believe one. One extraction is one sample: another `freeze` gives other Beliefs, other seeds and other labels, so never compare numbers across corpora.

On main at `10fde5a`, with #50 and #51 squash-merged, one replay of each corpus repeats the recorded semantic and lexical recall exactly. Fusion recall differs by at most 0.04.

## Corpora

Each directory holds `corpus.json`, the labels and the recorded `scores.md`.

| Directory | Extraction | Heads | S-04 seeds | Labelled references |
|---|---|---|---|---|
| `corpora/3b2dcee` | #50 at `3b2dcee`, typed turns and full-context extraction | 42 | 7 | 30 |
| `corpora/bedb3d7` | #50 at `bedb3d7`, the earlier joint run | 43 | 6 | 34 |

`corpora/3b2dcee` also holds the reduced replay above: `relevance-S-05.json` with 6 seeds and 19 references among 34 heads, and `scores-S-05.md`.
