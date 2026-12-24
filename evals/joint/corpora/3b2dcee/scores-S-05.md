# Scores with the seeds of S-05 on the reduced corpus of 3b2dcee

Recorded by `replay --without S-04,human --seed S-05` on main at `10fde5a`. Printed by `bun run score:joint`.

Seeds: 6. Labelled relevant references: 19, 1/3/4/3/3/5 per seed. Heads: 34.

Seeds from S-05, without S-04, human. Seeds left out because nothing relevant is labelled: 0.

The default limit gives the same hits as limit 10: true. Checkpoints disclosed: 7. Statuses: ready.

### View: raw

| Method | Query | Belief R@5 | R@10 | R@20 | Source R@5 | R@10 | R@20 | First relevant in top 20 | S-03 in top 20 | Feedback in top 20 | Siblings @10 | Relevant sources @10 | Misleading / unrelated @10 | Mean candidates @5/10/20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fusion | A | 0.00 | 0.39 | 0.78 | 0.00 | 0.44 | 0.78 | 5/6 (median 8) | 4/6 (median 17) | 0/6 | 0.48 | 1.3 | 0.5 / 2.3 | 5.0 / 10.0 / 20.0 |
| fusion | B | 0.00 | 0.39 | 0.61 | 0.00 | 0.44 | 0.67 | 5/6 (median 7) | 2/6 (median 19) | 0/6 | 0.50 | 1.3 | 0.5 / 2.2 | 5.0 / 10.0 / 20.0 |
| fusion | C | 0.00 | 0.48 | 0.68 | 0.00 | 0.56 | 0.72 | 5/6 (median 7) | 4/6 (median 19) | 0/6 | 0.50 | 1.7 | 0.3 / 2.0 | 5.0 / 10.0 / 20.0 |
| semantic | A | 0.11 | 0.52 | 0.78 | 0.17 | 0.61 | 0.78 | 5/6 (median 6) | 4/6 (median 14) | 0/6 | 0.48 | 1.8 | 0.5 / 1.8 | 5.0 / 10.0 / 20.0 |
| semantic | B | 0.00 | 0.39 | 0.66 | 0.00 | 0.44 | 0.72 | 5/6 (median 7) | 3/6 (median 17) | 0/6 | 0.50 | 1.3 | 0.5 / 2.2 | 5.0 / 10.0 / 20.0 |
| semantic | C | 0.03 | 0.46 | 0.74 | 0.06 | 0.56 | 0.78 | 5/6 (median 7) | 4/6 (median 19) | 0/6 | 0.50 | 1.7 | 0.7 / 1.7 | 5.0 / 10.0 / 20.0 |
| lexical | A | 0.18 | 0.44 | 0.48 | 0.22 | 0.50 | 0.56 | 5/6 (median 4) | 0/6 | 0/6 | 0.49 | 1.5 | 0.3 / 1.8 | 5.0 / 9.0 / 11.0 |
| lexical | B | 0.00 | 0.23 | 0.44 | 0.00 | 0.28 | 0.50 | 5/6 (median 7) | 0/6 | 0/6 | 0.50 | 0.8 | 1.0 / 2.2 | 5.0 / 10.0 / 18.3 |
| lexical | C | 0.18 | 0.48 | 0.48 | 0.22 | 0.56 | 0.56 | 5/6 (median 5) | 0/6 | 0/6 | 0.48 | 1.7 | 0.3 / 2.0 | 5.0 / 9.7 / 12.5 |

### View: excluded

| Method | Query | Belief R@5 | R@10 | R@20 | Source R@5 | R@10 | R@20 | First relevant in top 20 | S-03 in top 20 | Feedback in top 20 | Siblings @10 | Relevant sources @10 | Misleading / unrelated @10 | Mean candidates @5/10/20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fusion | A | 0.00 | 0.39 | 0.78 | 0.00 | 0.44 | 0.78 | 5/6 (median 7) | 4/6 (median 16) | 0/6 | 0.54 | 1.3 | 0.5 / 2.3 | 4.0 / 9.0 / 19.0 |
| fusion | B | 0.00 | 0.39 | 0.61 | 0.00 | 0.44 | 0.67 | 5/6 (median 6) | 2/6 (median 18) | 0/6 | 0.56 | 1.3 | 0.5 / 2.2 | 4.0 / 9.0 / 19.0 |
| fusion | C | 0.00 | 0.48 | 0.68 | 0.00 | 0.56 | 0.72 | 5/6 (median 6) | 4/6 (median 18) | 0/6 | 0.56 | 1.7 | 0.3 / 2.0 | 4.0 / 9.0 / 19.0 |
| semantic | A | 0.11 | 0.52 | 0.78 | 0.17 | 0.61 | 0.78 | 5/6 (median 5) | 4/6 (median 13) | 0/6 | 0.54 | 1.8 | 0.5 / 1.8 | 4.0 / 9.0 / 19.0 |
| semantic | B | 0.00 | 0.39 | 0.66 | 0.00 | 0.44 | 0.72 | 5/6 (median 6) | 3/6 (median 16) | 0/6 | 0.56 | 1.3 | 0.5 / 2.2 | 4.0 / 9.0 / 19.0 |
| semantic | C | 0.03 | 0.46 | 0.74 | 0.06 | 0.56 | 0.78 | 5/6 (median 6) | 4/6 (median 18) | 0/6 | 0.56 | 1.7 | 0.7 / 1.7 | 4.0 / 9.0 / 19.0 |
| lexical | A | 0.18 | 0.44 | 0.48 | 0.22 | 0.50 | 0.56 | 5/6 (median 3) | 0/6 | 0/6 | 0.56 | 1.5 | 0.3 / 1.8 | 4.0 / 8.0 / 10.0 |
| lexical | B | 0.00 | 0.23 | 0.44 | 0.00 | 0.28 | 0.50 | 5/6 (median 6) | 0/6 | 0/6 | 0.56 | 0.8 | 1.0 / 2.2 | 4.0 / 9.0 / 17.3 |
| lexical | C | 0.18 | 0.48 | 0.48 | 0.22 | 0.56 | 0.56 | 5/6 (median 4) | 0/6 | 0/6 | 0.54 | 1.7 | 0.3 / 2.0 | 4.0 / 8.7 / 11.5 |

### View: matched

| Method | Query | Belief R@5 | R@10 | R@20 | Source R@5 | R@10 | R@20 | First relevant in top 20 | S-03 in top 20 | Feedback in top 20 | Siblings @10 | Relevant sources @10 | Misleading / unrelated @10 | Mean candidates @5/10/20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fusion | A | 0.00 | 0.44 | 0.78 | 0.00 | 0.50 | 0.78 | 5/6 (median 7) | 4/6 (median 16) | 0/6 | 0.50 | 1.5 | 0.7 / 2.8 | 5.0 / 10.0 / 20.0 |
| fusion | B | 0.00 | 0.39 | 0.64 | 0.00 | 0.44 | 0.67 | 5/6 (median 6) | 2/6 (median 18) | 0/6 | 0.50 | 1.3 | 1.0 / 2.7 | 5.0 / 10.0 / 20.0 |
| fusion | C | 0.00 | 0.48 | 0.74 | 0.00 | 0.56 | 0.78 | 5/6 (median 6) | 4/6 (median 18) | 0/6 | 0.50 | 1.7 | 0.5 / 2.8 | 5.0 / 10.0 / 20.0 |
| semantic | A | 0.22 | 0.52 | 0.78 | 0.28 | 0.61 | 0.78 | 5/6 (median 5) | 4/6 (median 13) | 0/6 | 0.48 | 1.8 | 0.7 / 2.7 | 5.0 / 10.0 / 20.0 |
| semantic | B | 0.03 | 0.39 | 0.69 | 0.06 | 0.44 | 0.72 | 5/6 (median 6) | 3/6 (median 16) | 0/6 | 0.50 | 1.3 | 0.7 / 3.0 | 5.0 / 10.0 / 20.0 |
| semantic | C | 0.09 | 0.52 | 0.74 | 0.11 | 0.61 | 0.78 | 5/6 (median 6) | 4/6 (median 18) | 0/6 | 0.50 | 1.8 | 0.7 / 2.5 | 5.0 / 10.0 / 20.0 |
| lexical | A | 0.27 | 0.44 | 0.48 | 0.33 | 0.50 | 0.56 | 5/6 (median 3) | 0/6 | 0/6 | 0.53 | 1.5 | 0.5 / 2.2 | 5.0 / 8.5 / 10.0 |
| lexical | B | 0.03 | 0.33 | 0.44 | 0.06 | 0.39 | 0.50 | 5/6 (median 6) | 0/6 | 0/6 | 0.50 | 1.2 | 1.0 / 2.8 | 5.0 / 10.0 / 17.8 |
| lexical | C | 0.23 | 0.48 | 0.48 | 0.28 | 0.56 | 0.56 | 5/6 (median 4) | 0/6 | 0/6 | 0.50 | 1.7 | 0.5 / 2.5 | 5.0 / 9.3 / 11.5 |

### What each tool adds to fusion at 10 candidates (matched view, summed over seeds)

| Query | Fusion relevant | Semantic: new relevant / new not relevant | Lexical: new relevant / new not relevant | Fusion + both |
|---|---|---|---|---|
| A | 9/19 | 2 / 3 | 0 / 4 | 11/19 |
| B | 8/19 | 0 / 8 | 0 / 7 | 8/19 |
| C | 10/19 | 1 / 6 | 0 / 3 | 11/19 |

### Latency in ms, all limits

| Method | Calls | Median | p90 | Max |
|---|---|---|---|---|
| fusion | 126 | 69 | 89 | 113 |
| semantic | 126 | 48 | 73 | 103 |
| lexical | 126 | 27 | 39 | 53 |

### Per seed (matched view)

| Seed | Topic | Relevant | Query | Method | R@5 | R@10 | R@20 | First | S-03 | Feedback | Missing at 20 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| B-a9698735 | file addition (structural) | 1 | A | fusion | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1 |
| B-a9698735 | file addition (structural) | 1 | A | semantic | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1 |
| B-a9698735 | file addition (structural) | 1 | A | lexical | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1 |
| B-a9698735 | file addition (structural) | 1 | B | fusion | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1 |
| B-a9698735 | file addition (structural) | 1 | B | semantic | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1 |
| B-a9698735 | file addition (structural) | 1 | B | lexical | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1 |
| B-a9698735 | file addition (structural) | 1 | C | fusion | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1 |
| B-a9698735 | file addition (structural) | 1 | C | semantic | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1 |
| B-a9698735 | file addition (structural) | 1 | C | lexical | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1 |
| B-6a305a06 | function signature | 3 | A | fusion | 0.00 | 0.67 | 0.67 | 6 | – | – | S-03 ×1 |
| B-6a305a06 | function signature | 3 | A | semantic | 0.00 | 0.67 | 0.67 | 6 | – | – | S-03 ×1 |
| B-6a305a06 | function signature | 3 | A | lexical | 0.00 | 0.67 | 0.67 | 6 | – | – | S-03 ×1 |
| B-6a305a06 | function signature | 3 | B | fusion | 0.00 | 0.33 | 0.67 | 6 | – | – | S-03 ×1 |
| B-6a305a06 | function signature | 3 | B | semantic | 0.00 | 0.33 | 0.67 | 6 | – | – | S-03 ×1 |
| B-6a305a06 | function signature | 3 | B | lexical | 0.00 | 0.33 | 0.67 | 6 | – | – | S-03 ×1 |
| B-6a305a06 | function signature | 3 | C | fusion | 0.00 | 0.67 | 0.67 | 6 | – | – | S-03 ×1 |
| B-6a305a06 | function signature | 3 | C | semantic | 0.00 | 0.67 | 0.67 | 6 | – | – | S-03 ×1 |
| B-6a305a06 | function signature | 3 | C | lexical | 0.00 | 0.67 | 0.67 | 6 | – | – | S-03 ×1 |
| B-bfb6be6c | awaited call | 4 | A | fusion | 0.00 | 0.25 | 1.00 | 9 | 16 | – | none |
| B-bfb6be6c | awaited call | 4 | A | semantic | 0.25 | 0.50 | 1.00 | 2 | 13 | – | none |
| B-bfb6be6c | awaited call | 4 | A | lexical | 0.25 | 0.25 | 0.50 | 5 | – | – | S-03 ×2 |
| B-bfb6be6c | awaited call | 4 | B | fusion | 0.00 | 0.25 | 0.50 | 6 | – | – | S-03 ×2 |
| B-bfb6be6c | awaited call | 4 | B | semantic | 0.00 | 0.25 | 0.50 | 6 | – | – | S-03 ×2 |
| B-bfb6be6c | awaited call | 4 | B | lexical | 0.00 | 0.25 | 0.25 | 10 | – | – | S-03 ×2, S-01 ×1 |
| B-bfb6be6c | awaited call | 4 | C | fusion | 0.00 | 0.50 | 0.75 | 6 | 18 | – | S-03 ×1 |
| B-bfb6be6c | awaited call | 4 | C | semantic | 0.00 | 0.50 | 0.75 | 6 | 17 | – | S-03 ×1 |
| B-bfb6be6c | awaited call | 4 | C | lexical | 0.00 | 0.50 | 0.50 | 6 | – | – | S-03 ×2 |
| B-4be09618 | documentId argument | 3 | A | fusion | 0.00 | 0.67 | 1.00 | 7 | 14 | – | none |
| B-4be09618 | documentId argument | 3 | A | semantic | 0.33 | 0.67 | 1.00 | 5 | 11 | – | none |
| B-4be09618 | documentId argument | 3 | A | lexical | 0.67 | 0.67 | 0.67 | 3 | – | – | S-03 ×1 |
| B-4be09618 | documentId argument | 3 | B | fusion | 0.00 | 0.67 | 1.00 | 6 | 18 | – | none |
| B-4be09618 | documentId argument | 3 | B | semantic | 0.00 | 0.67 | 1.00 | 6 | 16 | – | none |
| B-4be09618 | documentId argument | 3 | B | lexical | 0.00 | 0.67 | 0.67 | 6 | – | – | S-03 ×1 |
| B-4be09618 | documentId argument | 3 | C | fusion | 0.00 | 0.67 | 1.00 | 8 | 19 | – | none |
| B-4be09618 | documentId argument | 3 | C | semantic | 0.33 | 0.67 | 1.00 | 5 | 18 | – | none |
| B-4be09618 | documentId argument | 3 | C | lexical | 0.67 | 0.67 | 0.67 | 3 | – | – | S-03 ×1 |
| B-f0c10e68 | publishedBy argument | 3 | A | fusion | 0.00 | 0.67 | 1.00 | 9 | 18 | – | none |
| B-f0c10e68 | publishedBy argument | 3 | A | semantic | 0.33 | 0.67 | 1.00 | 5 | 15 | – | none |
| B-f0c10e68 | publishedBy argument | 3 | A | lexical | 0.33 | 0.67 | 0.67 | 3 | – | – | S-03 ×1 |
| B-f0c10e68 | publishedBy argument | 3 | B | fusion | 0.00 | 0.67 | 0.67 | 6 | – | – | S-03 ×1 |
| B-f0c10e68 | publishedBy argument | 3 | B | semantic | 0.00 | 0.67 | 1.00 | 6 | 17 | – | none |
| B-f0c10e68 | publishedBy argument | 3 | B | lexical | 0.00 | 0.33 | 0.67 | 7 | – | – | S-03 ×1 |
| B-f0c10e68 | publishedBy argument | 3 | C | fusion | 0.00 | 0.67 | 1.00 | 6 | 18 | – | none |
| B-f0c10e68 | publishedBy argument | 3 | C | semantic | 0.00 | 0.67 | 1.00 | 6 | 18 | – | none |
| B-f0c10e68 | publishedBy argument | 3 | C | lexical | 0.33 | 0.67 | 0.67 | 4 | – | – | S-03 ×1 |
| B-e6440fd1 | visibility default | 5 | A | fusion | 0.00 | 0.40 | 1.00 | 6 | 16 | – | none |
| B-e6440fd1 | visibility default | 5 | A | semantic | 0.40 | 0.60 | 1.00 | 1 | 7 | – | none |
| B-e6440fd1 | visibility default | 5 | A | lexical | 0.40 | 0.40 | 0.40 | 2 | – | – | S-03 ×3 |
| B-e6440fd1 | visibility default | 5 | B | fusion | 0.00 | 0.40 | 1.00 | 6 | 16 | – | none |
| B-e6440fd1 | visibility default | 5 | B | semantic | 0.20 | 0.40 | 1.00 | 5 | 12 | – | none |
| B-e6440fd1 | visibility default | 5 | B | lexical | 0.20 | 0.40 | 0.40 | 5 | – | – | S-03 ×3 |
| B-e6440fd1 | visibility default | 5 | C | fusion | 0.00 | 0.40 | 1.00 | 7 | 12 | – | none |
| B-e6440fd1 | visibility default | 5 | C | semantic | 0.20 | 0.60 | 1.00 | 3 | 9 | – | none |
| B-e6440fd1 | visibility default | 5 | C | lexical | 0.40 | 0.40 | 0.40 | 3 | – | – | S-03 ×3 |

### Expansion by exact revision (limit 20)

| Capability | Relevant | Relevant and absent from default search | Cross-source hits | Cross-source noise | Siblings | Median ms | Unindexed revision |
|---|---|---|---|---|---|---|---|
| memory.cluster | 0/19 | 0 | 0 | 0 | 30 | 10.0 | 0 hits: B-ee21b5c3-e88f-4e14-b359-2ede3f87bef7@2 was not an active head in the graph at commit 7. |
| memory.neighbors | 0/19 | 0 | 0 | 0 | 30 | 23.2 | 0 hits: B-ee21b5c3-e88f-4e14-b359-2ede3f87bef7@2 was not an indexed head at commit 7. |

Refresh 26.5 ms. 7 clusters: S-06 (9), S-01 (5), S-02 (5), S-08 (3), S-03 (4), S-05 (6), S-07 (2).
