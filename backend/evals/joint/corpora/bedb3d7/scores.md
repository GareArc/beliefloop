# Scores on the preserved corpus of bedb3d7

Recorded by `replay` with #51 at `4ca3b95`. Printed by `bun run score:joint`.

Seeds: 6. Labelled relevant references: 34, 3/7/7/5/5/7 per seed. Heads: 43.

The default limit gives the same hits as limit 10: true. Checkpoints disclosed: 9. Statuses: ready.

### View: raw

| Method | Query | Belief R@5 | R@10 | R@20 | Source R@5 | R@10 | R@20 | First relevant in top 20 | S-03 in top 20 | Feedback in top 20 | Siblings @10 | Relevant sources @10 | Misleading / unrelated @10 | Mean candidates @5/10/20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fusion | A | 0.07 | 0.39 | 0.60 | 0.10 | 0.52 | 0.77 | 6/6 (median 7) | 2/6 (median 20) | 0/6 | 0.40 | 2.0 | 0.0 / 2.8 | 5.0 / 10.0 / 20.0 |
| fusion | B | 0.00 | 0.24 | 0.46 | 0.00 | 0.29 | 0.56 | 6/6 (median 7) | 0/6 | 0/6 | 0.50 | 1.0 | 0.2 / 2.5 | 5.0 / 10.0 / 20.0 |
| fusion | C | 0.02 | 0.41 | 0.52 | 0.03 | 0.56 | 0.64 | 6/6 (median 7) | 0/6 | 0/6 | 0.50 | 2.2 | 0.2 / 1.5 | 5.0 / 10.0 / 20.0 |
| semantic | A | 0.30 | 0.52 | 0.76 | 0.42 | 0.63 | 0.88 | 6/6 (median 4) | 4/6 (median 18) | 1/6 (median 20) | 0.33 | 2.5 | 0.2 / 2.5 | 5.0 / 10.0 / 20.0 |
| semantic | B | 0.10 | 0.35 | 0.51 | 0.15 | 0.43 | 0.63 | 6/6 (median 6) | 1/6 (median 16) | 0/6 | 0.48 | 1.7 | 0.0 / 2.2 | 5.0 / 10.0 / 20.0 |
| semantic | C | 0.18 | 0.43 | 0.54 | 0.27 | 0.55 | 0.67 | 6/6 (median 5) | 1/6 (median 8) | 0/6 | 0.47 | 2.2 | 0.2 / 1.7 | 5.0 / 10.0 / 20.0 |
| lexical | A | 0.24 | 0.37 | 0.47 | 0.35 | 0.52 | 0.60 | 5/6 (median 2) | 1/6 (median 11) | 0/6 | 0.50 | 2.0 | 0.2 / 1.0 | 5.0 / 8.0 / 9.0 |
| lexical | B | 0.00 | 0.37 | 0.45 | 0.00 | 0.48 | 0.56 | 6/6 (median 7) | 0/6 | 0/6 | 0.50 | 1.8 | 0.2 / 1.7 | 5.0 / 10.0 / 20.0 |
| lexical | C | 0.15 | 0.40 | 0.40 | 0.23 | 0.56 | 0.56 | 5/6 (median 2) | 0/6 | 0/6 | 0.48 | 2.2 | 0.3 / 1.2 | 5.0 / 8.8 / 10.5 |

### View: excluded

| Method | Query | Belief R@5 | R@10 | R@20 | Source R@5 | R@10 | R@20 | First relevant in top 20 | S-03 in top 20 | Feedback in top 20 | Siblings @10 | Relevant sources @10 | Misleading / unrelated @10 | Mean candidates @5/10/20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fusion | A | 0.07 | 0.39 | 0.60 | 0.10 | 0.52 | 0.77 | 6/6 (median 6) | 2/6 (median 19) | 0/6 | 0.44 | 2.0 | 0.0 / 2.8 | 4.2 / 9.0 / 19.0 |
| fusion | B | 0.00 | 0.24 | 0.46 | 0.00 | 0.29 | 0.56 | 6/6 (median 6) | 0/6 | 0/6 | 0.56 | 1.0 | 0.2 / 2.5 | 4.0 / 9.0 / 19.0 |
| fusion | C | 0.02 | 0.41 | 0.52 | 0.03 | 0.56 | 0.64 | 6/6 (median 6) | 0/6 | 0/6 | 0.56 | 2.2 | 0.2 / 1.5 | 4.2 / 9.0 / 19.0 |
| semantic | A | 0.30 | 0.52 | 0.76 | 0.42 | 0.63 | 0.88 | 6/6 (median 3) | 4/6 (median 17) | 1/6 (median 19) | 0.37 | 2.5 | 0.2 / 2.5 | 4.0 / 9.0 / 19.0 |
| semantic | B | 0.10 | 0.35 | 0.51 | 0.15 | 0.43 | 0.63 | 6/6 (median 5) | 1/6 (median 15) | 0/6 | 0.54 | 1.7 | 0.0 / 2.2 | 4.0 / 9.0 / 19.0 |
| semantic | C | 0.18 | 0.43 | 0.54 | 0.27 | 0.55 | 0.67 | 6/6 (median 4) | 1/6 (median 7) | 0/6 | 0.52 | 2.2 | 0.2 / 1.7 | 4.0 / 9.0 / 19.0 |
| lexical | A | 0.24 | 0.37 | 0.47 | 0.35 | 0.52 | 0.60 | 5/6 (median 1) | 1/6 (median 10) | 0/6 | 0.58 | 2.0 | 0.2 / 1.0 | 4.0 / 7.0 / 8.0 |
| lexical | B | 0.00 | 0.37 | 0.45 | 0.00 | 0.48 | 0.56 | 6/6 (median 6) | 0/6 | 0/6 | 0.56 | 1.8 | 0.2 / 1.7 | 4.0 / 9.0 / 19.0 |
| lexical | C | 0.15 | 0.40 | 0.40 | 0.23 | 0.56 | 0.56 | 5/6 (median 1) | 0/6 | 0/6 | 0.55 | 2.2 | 0.3 / 1.2 | 4.0 / 7.8 / 9.5 |

### View: matched

| Method | Query | Belief R@5 | R@10 | R@20 | Source R@5 | R@10 | R@20 | First relevant in top 20 | S-03 in top 20 | Feedback in top 20 | Siblings @10 | Relevant sources @10 | Misleading / unrelated @10 | Mean candidates @5/10/20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fusion | A | 0.10 | 0.41 | 0.60 | 0.14 | 0.56 | 0.77 | 6/6 (median 6) | 2/6 (median 19) | 0/6 | 0.40 | 2.2 | 0.0 / 3.7 | 5.0 / 10.0 / 20.0 |
| fusion | B | 0.00 | 0.30 | 0.48 | 0.00 | 0.38 | 0.60 | 6/6 (median 6) | 0/6 | 0/6 | 0.50 | 1.3 | 0.2 / 3.2 | 5.0 / 10.0 / 20.0 |
| fusion | C | 0.07 | 0.41 | 0.52 | 0.11 | 0.56 | 0.64 | 6/6 (median 6) | 0/6 | 0/6 | 0.50 | 2.2 | 0.2 / 2.5 | 5.0 / 10.0 / 20.0 |
| semantic | A | 0.36 | 0.54 | 0.76 | 0.47 | 0.63 | 0.88 | 6/6 (median 3) | 4/6 (median 17) | 1/6 (median 19) | 0.35 | 2.5 | 0.2 / 3.2 | 5.0 / 10.0 / 20.0 |
| semantic | B | 0.18 | 0.37 | 0.54 | 0.27 | 0.43 | 0.67 | 6/6 (median 5) | 1/6 (median 15) | 0/6 | 0.48 | 1.7 | 0.0 / 3.0 | 5.0 / 10.0 / 20.0 |
| semantic | C | 0.24 | 0.46 | 0.57 | 0.35 | 0.59 | 0.67 | 6/6 (median 4) | 1/6 (median 7) | 0/6 | 0.47 | 2.3 | 0.2 / 2.5 | 5.0 / 10.0 / 20.0 |
| lexical | A | 0.27 | 0.43 | 0.47 | 0.39 | 0.60 | 0.60 | 5/6 (median 1) | 1/6 (median 10) | 0/6 | 0.56 | 2.3 | 0.2 / 1.0 | 4.8 / 7.3 / 8.0 |
| lexical | B | 0.00 | 0.37 | 0.45 | 0.00 | 0.48 | 0.56 | 6/6 (median 6) | 0/6 | 0/6 | 0.50 | 1.8 | 0.3 / 2.5 | 5.0 / 10.0 / 20.0 |
| lexical | C | 0.22 | 0.40 | 0.40 | 0.32 | 0.56 | 0.56 | 5/6 (median 1) | 0/6 | 0/6 | 0.56 | 2.2 | 0.3 / 1.3 | 5.0 / 8.3 / 9.5 |

### What each tool adds to fusion at 10 candidates (matched view, summed over seeds)

| Query | Fusion relevant | Semantic: new relevant / new not relevant | Lexical: new relevant / new not relevant | Fusion + both |
|---|---|---|---|---|
| A | 14/34 | 5 / 5 | 2 / 3 | 20/34 |
| B | 10/34 | 4 / 4 | 4 / 4 | 15/34 |
| C | 14/34 | 2 / 6 | 1 / 5 | 17/34 |

### Latency in ms, all limits

| Method | Calls | Median | p90 | Max |
|---|---|---|---|---|
| fusion | 126 | 74 | 101 | 181 |
| semantic | 126 | 41 | 67 | 136 |
| lexical | 126 | 27 | 48 | 67 |

### Per seed (matched view)

| Seed | Topic | Relevant | Query | Method | R@5 | R@10 | R@20 | First | S-03 | Feedback | Missing at 20 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| B-1bd4c48a | file creation (structural) | 3 | A | fusion | 0.00 | 0.33 | 0.33 | 6 | – | – | S-03 ×2 |
| B-1bd4c48a | file creation (structural) | 3 | A | semantic | 0.33 | 0.33 | 0.33 | 2 | – | – | S-03 ×2 |
| B-1bd4c48a | file creation (structural) | 3 | A | lexical | 0.33 | 0.33 | 0.33 | 1 | – | – | S-03 ×2 |
| B-1bd4c48a | file creation (structural) | 3 | B | fusion | 0.00 | 0.33 | 0.33 | 6 | – | – | S-03 ×2 |
| B-1bd4c48a | file creation (structural) | 3 | B | semantic | 0.33 | 0.33 | 0.33 | 3 | – | – | S-03 ×2 |
| B-1bd4c48a | file creation (structural) | 3 | B | lexical | 0.00 | 0.33 | 0.33 | 6 | – | – | S-03 ×2 |
| B-1bd4c48a | file creation (structural) | 3 | C | fusion | 0.00 | 0.33 | 0.33 | 6 | – | – | S-03 ×2 |
| B-1bd4c48a | file creation (structural) | 3 | C | semantic | 0.33 | 0.33 | 0.33 | 2 | – | – | S-03 ×2 |
| B-1bd4c48a | file creation (structural) | 3 | C | lexical | 0.33 | 0.33 | 0.33 | 1 | – | – | S-03 ×2 |
| B-770febf4 | exported function signature | 7 | A | fusion | 0.00 | 0.43 | 0.71 | 6 | – | – | S-03 ×2 |
| B-770febf4 | exported function signature | 7 | A | semantic | 0.14 | 0.57 | 0.71 | 2 | – | – | S-03 ×2 |
| B-770febf4 | exported function signature | 7 | A | lexical | 0.29 | 0.43 | 0.43 | 1 | – | – | S-03 ×2, S-05 ×2 |
| B-770febf4 | exported function signature | 7 | B | fusion | 0.00 | 0.57 | 0.71 | 6 | – | – | S-03 ×2 |
| B-770febf4 | exported function signature | 7 | B | semantic | 0.14 | 0.57 | 0.71 | 5 | – | – | S-03 ×2 |
| B-770febf4 | exported function signature | 7 | B | lexical | 0.00 | 0.57 | 0.71 | 6 | – | – | S-03 ×2 |
| B-770febf4 | exported function signature | 7 | C | fusion | 0.14 | 0.43 | 0.71 | 5 | – | – | S-03 ×2 |
| B-770febf4 | exported function signature | 7 | C | semantic | 0.14 | 0.57 | 0.71 | 2 | – | – | S-03 ×2 |
| B-770febf4 | exported function signature | 7 | C | lexical | 0.29 | 0.43 | 0.43 | 1 | – | – | S-03 ×2, S-05 ×2 |
| B-2180b600 | iteration and await | 7 | A | fusion | 0.00 | 0.29 | 0.71 | 7 | 17 | – | S-03 ×2 |
| B-2180b600 | iteration and await | 7 | A | semantic | 0.29 | 0.29 | 0.71 | 4 | 16 | – | S-03 ×2 |
| B-2180b600 | iteration and await | 7 | A | lexical | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×3, S-05 ×2, S-01 ×1, S-02 ×1 |
| B-2180b600 | iteration and await | 7 | B | fusion | 0.00 | 0.29 | 0.43 | 6 | – | – | S-03 ×3, S-01 ×1 |
| B-2180b600 | iteration and await | 7 | B | semantic | 0.00 | 0.29 | 0.43 | 6 | – | – | S-03 ×3, S-02 ×1 |
| B-2180b600 | iteration and await | 7 | B | lexical | 0.00 | 0.29 | 0.43 | 6 | – | – | S-03 ×3, S-01 ×1 |
| B-2180b600 | iteration and await | 7 | C | fusion | 0.00 | 0.29 | 0.43 | 7 | – | – | S-03 ×3, S-02 ×1 |
| B-2180b600 | iteration and await | 7 | C | semantic | 0.14 | 0.29 | 0.43 | 5 | – | – | S-03 ×3, S-02 ×1 |
| B-2180b600 | iteration and await | 7 | C | lexical | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×3, S-05 ×2, S-01 ×1, S-02 ×1 |
| B-1181fb6e | documentId | 5 | A | fusion | 0.20 | 0.60 | 0.80 | 6 | 19 | – | S-03 ×1 |
| B-1181fb6e | documentId | 5 | A | semantic | 0.60 | 0.60 | 1.00 | 3 | 17 | – | none |
| B-1181fb6e | documentId | 5 | A | lexical | 0.40 | 0.80 | 1.00 | 4 | 10 | – | none |
| B-1181fb6e | documentId | 5 | B | fusion | 0.00 | 0.40 | 0.60 | 6 | – | – | S-03 ×2 |
| B-1181fb6e | documentId | 5 | B | semantic | 0.20 | 0.40 | 0.60 | 5 | – | – | S-03 ×2 |
| B-1181fb6e | documentId | 5 | B | lexical | 0.00 | 0.20 | 0.40 | 6 | – | – | S-03 ×2, S-01 ×1 |
| B-1181fb6e | documentId | 5 | C | fusion | 0.00 | 0.60 | 0.60 | 6 | – | – | S-03 ×2 |
| B-1181fb6e | documentId | 5 | C | semantic | 0.40 | 0.60 | 0.60 | 4 | – | – | S-03 ×2 |
| B-1181fb6e | documentId | 5 | C | lexical | 0.20 | 0.60 | 0.60 | 5 | – | – | S-03 ×2 |
| B-fbd94912 | publishedBy member.id | 5 | A | fusion | 0.00 | 0.40 | 0.60 | 8 | – | – | S-03 ×2 |
| B-fbd94912 | publishedBy member.id | 5 | A | semantic | 0.20 | 0.60 | 0.80 | 4 | 17 | – | S-03 ×1 |
| B-fbd94912 | publishedBy member.id | 5 | A | lexical | 0.20 | 0.60 | 0.60 | 3 | – | – | S-03 ×2 |
| B-fbd94912 | publishedBy member.id | 5 | B | fusion | 0.00 | 0.20 | 0.40 | 7 | – | – | S-03 ×2, S-01 ×1 |
| B-fbd94912 | publishedBy member.id | 5 | B | semantic | 0.00 | 0.20 | 0.60 | 7 | – | – | S-03 ×2 |
| B-fbd94912 | publishedBy member.id | 5 | B | lexical | 0.00 | 0.40 | 0.40 | 7 | – | – | S-03 ×2, S-01 ×1 |
| B-fbd94912 | publishedBy member.id | 5 | C | fusion | 0.00 | 0.40 | 0.60 | 7 | – | – | S-03 ×2 |
| B-fbd94912 | publishedBy member.id | 5 | C | semantic | 0.00 | 0.40 | 0.60 | 6 | – | – | S-03 ×2 |
| B-fbd94912 | publishedBy member.id | 5 | C | lexical | 0.20 | 0.60 | 0.60 | 5 | – | – | S-03 ×2 |
| B-5bedce20 | visibility default | 7 | A | fusion | 0.43 | 0.43 | 0.43 | 1 | – | – | S-03 ×3, human ×1 |
| B-5bedce20 | visibility default | 7 | A | semantic | 0.57 | 0.86 | 1.00 | 1 | 4 | 19 | none |
| B-5bedce20 | visibility default | 7 | A | lexical | 0.43 | 0.43 | 0.43 | 1 | – | – | S-03 ×3, human ×1 |
| B-5bedce20 | visibility default | 7 | B | fusion | 0.00 | 0.00 | 0.43 | 15 | – | – | S-03 ×3, human ×1 |
| B-5bedce20 | visibility default | 7 | B | semantic | 0.43 | 0.43 | 0.57 | 1 | 15 | – | S-03 ×2, human ×1 |
| B-5bedce20 | visibility default | 7 | B | lexical | 0.00 | 0.43 | 0.43 | 6 | – | – | S-03 ×3, human ×1 |
| B-5bedce20 | visibility default | 7 | C | fusion | 0.29 | 0.43 | 0.43 | 4 | – | – | S-03 ×3, human ×1 |
| B-5bedce20 | visibility default | 7 | C | semantic | 0.43 | 0.57 | 0.71 | 1 | 7 | – | S-03 ×1, human ×1 |
| B-5bedce20 | visibility default | 7 | C | lexical | 0.29 | 0.43 | 0.43 | 1 | – | – | S-03 ×3, human ×1 |

### Expansion by exact revision (limit 20)

| Capability | Relevant | Relevant and absent from default search | Cross-source hits | Cross-source noise | Siblings | Median ms | Unindexed revision |
|---|---|---|---|---|---|---|---|
| memory.cluster | 0/34 | 0 | 0 | 0 | 30 | 30.3 | 0 hits: B-19ea65a7-1343-43c0-8003-39d176806dec@2 was not an active head in the graph at commit 9. |
| memory.neighbors | 0/34 | 0 | 0 | 0 | 30 | 61.1 | 0 hits: B-19ea65a7-1343-43c0-8003-39d176806dec@2 was not an indexed head at commit 9. |

Refresh 22.9 ms. 9 clusters: S-05 (9), S-06 (7), S-04 (6), human (1), S-03 (5), S-07 (2), S-01 (5), S-08 (3), S-02 (5).
