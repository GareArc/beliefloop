# Diagnosis of indirect findings

Material and sanitized results of one controlled diagnosis. Separate from the benchmark in the parent folder, whose inputs, corpus, scenarios and labels are unchanged. Production code is only wrapped, never changed.

| File | What it holds |
|---|---|
| `inputs.json`, `criteria.json` | Invented inputs and what a reader expects, committed before any model saw them |
| `corpus.json` | The same inputs as the real Providers admitted them, once |
| `results/runs.json` | One line per diagnostic run: stages of the chain, queries, decision, cost |
| `results/retrieval.json` | Retrieval probes at limits 5, 10 and 20, per method |
| `results/trajectories-recorded.md` | The 12 runs recorded before this diagnosis, reconstructed from their Traces |
| `results/trajectories-diagnostic.md` | The new runs. None of them is a recorded original |

`scripts/diagnose-run.ts` freezes material, probes retrieval and runs experiments. `scripts/diagnose-indirect.ts`, `diagnose-summary.ts` and `diagnose-trajectories.ts` read run files. The results hold no reasoning text and no raw Trace.
