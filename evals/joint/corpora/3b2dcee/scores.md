# Scores on the corpus of 3b2dcee

Recorded with #50 at `3b2dcee` and #51 at `4ca3b95`, merged. Printed by `bun run score:joint`.

Seeds: 7. Labelled relevant references: 30, 2/4/4/5/4/4/7 per seed. Heads: 42.

The default limit gives the same hits as limit 10: true. Checkpoints disclosed: 9. Statuses: ready.

### View: raw

| Method | Query | Belief R@5 | R@10 | R@20 | Source R@5 | R@10 | R@20 | First relevant in top 20 | S-03 in top 20 | Feedback in top 20 | Siblings @10 | Relevant sources @10 | Misleading / unrelated @10 | Mean candidates @5/10/20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fusion | A | 0.06 | 0.45 | 0.75 | 0.09 | 0.47 | 0.76 | 7/7 (median 8) | 5/7 (median 16) | 0/7 | 0.53 | 1.9 | 0.1 / 1.6 | 5.0 / 10.0 / 20.0 |
| fusion | B | 0.00 | 0.45 | 0.58 | 0.00 | 0.48 | 0.62 | 7/7 (median 8) | 0/7 | 0/7 | 0.60 | 1.9 | 0.1 / 1.0 | 5.0 / 10.0 / 20.0 |
| fusion | C | 0.06 | 0.32 | 0.74 | 0.06 | 0.36 | 0.79 | 7/7 (median 8) | 5/7 (median 18) | 0/7 | 0.53 | 1.4 | 0.1 / 2.1 | 5.0 / 10.0 / 20.0 |
| semantic | A | 0.29 | 0.48 | 0.77 | 0.33 | 0.51 | 0.79 | 7/7 (median 3) | 5/7 (median 16) | 1/7 (median 17) | 0.47 | 2.0 | 0.3 / 1.9 | 5.0 / 10.0 / 20.0 |
| semantic | B | 0.11 | 0.38 | 0.60 | 0.13 | 0.41 | 0.65 | 7/7 (median 8) | 1/7 (median 18) | 0/7 | 0.60 | 1.6 | 0.3 / 1.1 | 5.0 / 10.0 / 20.0 |
| semantic | C | 0.25 | 0.47 | 0.76 | 0.27 | 0.51 | 0.79 | 7/7 (median 3) | 5/7 (median 16) | 1/7 (median 17) | 0.43 | 2.0 | 0.4 / 2.3 | 5.0 / 10.0 / 20.0 |
| lexical | A | 0.15 | 0.54 | 0.62 | 0.19 | 0.54 | 0.61 | 6/7 (median 7) | 3/7 (median 10) | 1/7 (median 17) | 0.55 | 2.1 | 0.3 / 0.4 | 5.0 / 8.9 / 12.0 |
| lexical | B | 0.00 | 0.41 | 0.55 | 0.00 | 0.44 | 0.59 | 7/7 (median 8) | 0/7 | 0/7 | 0.60 | 1.7 | 0.0 / 1.3 | 5.0 / 10.0 / 20.0 |
| lexical | C | 0.17 | 0.44 | 0.55 | 0.19 | 0.47 | 0.58 | 5/7 (median 5) | 3/7 (median 11) | 0/7 | 0.59 | 1.9 | 0.3 / 0.6 | 5.0 / 8.6 / 12.7 |

### View: excluded

| Method | Query | Belief R@5 | R@10 | R@20 | Source R@5 | R@10 | R@20 | First relevant in top 20 | S-03 in top 20 | Feedback in top 20 | Siblings @10 | Relevant sources @10 | Misleading / unrelated @10 | Mean candidates @5/10/20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fusion | A | 0.06 | 0.45 | 0.75 | 0.09 | 0.47 | 0.76 | 7/7 (median 7) | 5/7 (median 15) | 0/7 | 0.59 | 1.9 | 0.1 / 1.6 | 4.0 / 9.0 / 19.0 |
| fusion | B | 0.00 | 0.45 | 0.58 | 0.00 | 0.48 | 0.62 | 7/7 (median 7) | 0/7 | 0/7 | 0.67 | 1.9 | 0.1 / 1.0 | 4.0 / 9.0 / 19.0 |
| fusion | C | 0.06 | 0.32 | 0.74 | 0.06 | 0.36 | 0.79 | 7/7 (median 7) | 5/7 (median 17) | 0/7 | 0.59 | 1.4 | 0.1 / 2.1 | 4.0 / 9.0 / 19.0 |
| semantic | A | 0.29 | 0.48 | 0.77 | 0.33 | 0.51 | 0.79 | 7/7 (median 2) | 5/7 (median 15) | 1/7 (median 16) | 0.52 | 2.0 | 0.3 / 1.9 | 4.0 / 9.0 / 19.0 |
| semantic | B | 0.11 | 0.38 | 0.60 | 0.13 | 0.41 | 0.65 | 7/7 (median 7) | 1/7 (median 17) | 0/7 | 0.67 | 1.6 | 0.3 / 1.1 | 4.0 / 9.0 / 19.0 |
| semantic | C | 0.25 | 0.47 | 0.76 | 0.27 | 0.51 | 0.79 | 7/7 (median 2) | 5/7 (median 15) | 1/7 (median 16) | 0.48 | 2.0 | 0.4 / 2.3 | 4.0 / 9.0 / 19.0 |
| lexical | A | 0.15 | 0.54 | 0.62 | 0.19 | 0.54 | 0.61 | 6/7 (median 6) | 3/7 (median 9) | 1/7 (median 16) | 0.63 | 2.1 | 0.3 / 0.4 | 4.0 / 7.9 / 11.0 |
| lexical | B | 0.00 | 0.41 | 0.55 | 0.00 | 0.44 | 0.59 | 7/7 (median 7) | 0/7 | 0/7 | 0.67 | 1.7 | 0.0 / 1.3 | 4.0 / 9.0 / 19.0 |
| lexical | C | 0.17 | 0.44 | 0.55 | 0.19 | 0.47 | 0.58 | 5/7 (median 4) | 3/7 (median 10) | 0/7 | 0.68 | 1.9 | 0.3 / 0.6 | 4.0 / 7.6 / 11.7 |

### View: matched

| Method | Query | Belief R@5 | R@10 | R@20 | Source R@5 | R@10 | R@20 | First relevant in top 20 | S-03 in top 20 | Feedback in top 20 | Siblings @10 | Relevant sources @10 | Misleading / unrelated @10 | Mean candidates @5/10/20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fusion | A | 0.06 | 0.51 | 0.78 | 0.09 | 0.51 | 0.79 | 7/7 (median 7) | 5/7 (median 15) | 1/7 (median 20) | 0.53 | 2.0 | 0.3 / 2.1 | 5.0 / 10.0 / 20.0 |
| fusion | B | 0.00 | 0.48 | 0.61 | 0.00 | 0.51 | 0.66 | 7/7 (median 7) | 0/7 | 0/7 | 0.60 | 2.0 | 0.3 / 1.7 | 5.0 / 10.0 / 20.0 |
| fusion | C | 0.08 | 0.40 | 0.74 | 0.09 | 0.44 | 0.79 | 7/7 (median 7) | 5/7 (median 17) | 0/7 | 0.54 | 1.7 | 0.1 / 2.7 | 5.0 / 10.0 / 20.0 |
| semantic | A | 0.32 | 0.57 | 0.80 | 0.36 | 0.58 | 0.82 | 7/7 (median 2) | 5/7 (median 15) | 1/7 (median 16) | 0.47 | 2.3 | 0.3 / 2.4 | 5.0 / 10.0 / 20.0 |
| semantic | B | 0.13 | 0.38 | 0.60 | 0.16 | 0.41 | 0.65 | 7/7 (median 7) | 1/7 (median 17) | 0/7 | 0.60 | 1.6 | 0.3 / 2.1 | 5.0 / 10.0 / 20.0 |
| semantic | C | 0.30 | 0.50 | 0.76 | 0.34 | 0.54 | 0.79 | 7/7 (median 2) | 5/7 (median 15) | 1/7 (median 16) | 0.47 | 2.1 | 0.4 / 2.7 | 5.0 / 10.0 / 20.0 |
| lexical | A | 0.22 | 0.54 | 0.62 | 0.26 | 0.54 | 0.61 | 6/7 (median 6) | 3/7 (median 9) | 1/7 (median 16) | 0.61 | 2.1 | 0.3 / 0.9 | 5.0 / 8.4 / 11.0 |
| lexical | B | 0.00 | 0.48 | 0.55 | 0.00 | 0.51 | 0.59 | 7/7 (median 7) | 0/7 | 0/7 | 0.60 | 2.0 | 0.0 / 2.0 | 5.0 / 10.0 / 20.0 |
| lexical | C | 0.20 | 0.47 | 0.55 | 0.23 | 0.51 | 0.58 | 5/7 (median 4) | 3/7 (median 10) | 0/7 | 0.66 | 2.0 | 0.3 / 0.9 | 5.0 / 8.1 / 11.9 |

### What each tool adds to fusion at 10 candidates (matched view, summed over seeds)

| Query | Fusion relevant | Semantic: new relevant / new not relevant | Lexical: new relevant / new not relevant | Fusion + both |
|---|---|---|---|---|
| A | 16/30 | 2 / 5 | 1 / 5 | 19/30 |
| B | 14/30 | 0 / 6 | 2 / 7 | 16/30 |
| C | 12/30 | 3 / 7 | 3 / 5 | 16/30 |

### Latency in ms, all limits

| Method | Calls | Median | p90 | Max |
|---|---|---|---|---|
| fusion | 147 | 59 | 89 | 113 |
| semantic | 147 | 35 | 63 | 97 |
| lexical | 147 | 22 | 39 | 50 |

### Per seed (matched view)

| Seed | Topic | Relevant | Query | Method | R@5 | R@10 | R@20 | First | S-03 | Feedback | Missing at 20 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| B-3f355219 | file creation (structural) | 2 | A | fusion | 0.00 | 0.50 | 0.50 | 8 | – | – | S-03 ×1 |
| B-3f355219 | file creation (structural) | 2 | A | semantic | 0.50 | 0.50 | 0.50 | 2 | – | – | S-03 ×1 |
| B-3f355219 | file creation (structural) | 2 | A | lexical | 0.00 | 0.50 | 0.50 | 8 | – | – | S-03 ×1 |
| B-3f355219 | file creation (structural) | 2 | B | fusion | 0.00 | 0.50 | 0.50 | 7 | – | – | S-03 ×1 |
| B-3f355219 | file creation (structural) | 2 | B | semantic | 0.50 | 0.50 | 0.50 | 3 | – | – | S-03 ×1 |
| B-3f355219 | file creation (structural) | 2 | B | lexical | 0.00 | 0.50 | 0.50 | 7 | – | – | S-03 ×1 |
| B-3f355219 | file creation (structural) | 2 | C | fusion | 0.00 | 0.50 | 0.50 | 8 | – | – | S-03 ×1 |
| B-3f355219 | file creation (structural) | 2 | C | semantic | 0.50 | 0.50 | 0.50 | 2 | – | – | S-03 ×1 |
| B-3f355219 | file creation (structural) | 2 | C | lexical | 0.00 | 0.50 | 0.50 | 8 | – | – | S-03 ×1 |
| B-3483c880 | function signature | 4 | A | fusion | 0.00 | 0.75 | 0.75 | 7 | – | – | S-03 ×1 |
| B-3483c880 | function signature | 4 | A | semantic | 0.25 | 0.75 | 0.75 | 5 | – | – | S-03 ×1 |
| B-3483c880 | function signature | 4 | A | lexical | 0.00 | 0.75 | 0.75 | 6 | – | – | S-03 ×1 |
| B-3483c880 | function signature | 4 | B | fusion | 0.00 | 0.50 | 0.75 | 7 | – | – | S-03 ×1 |
| B-3483c880 | function signature | 4 | B | semantic | 0.00 | 0.50 | 0.75 | 7 | – | – | S-03 ×1 |
| B-3483c880 | function signature | 4 | B | lexical | 0.00 | 0.50 | 0.50 | 7 | – | – | S-03 ×1, S-01 ×1 |
| B-3483c880 | function signature | 4 | C | fusion | 0.00 | 0.75 | 0.75 | 7 | – | – | S-03 ×1 |
| B-3483c880 | function signature | 4 | C | semantic | 0.25 | 0.75 | 0.75 | 5 | – | – | S-03 ×1 |
| B-3483c880 | function signature | 4 | C | lexical | 0.00 | 0.75 | 0.75 | 6 | – | – | S-03 ×1 |
| B-8ab15011 | iteration | 4 | A | fusion | 0.00 | 0.00 | 0.75 | 14 | 16 | – | S-02 ×1 |
| B-8ab15011 | iteration | 4 | A | semantic | 0.00 | 0.00 | 0.75 | 13 | 15 | – | S-02 ×1 |
| B-8ab15011 | iteration | 4 | A | lexical | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1, S-05 ×1, S-01 ×1, S-02 ×1 |
| B-8ab15011 | iteration | 4 | B | fusion | 0.00 | 0.25 | 0.50 | 9 | – | – | S-03 ×1, S-01 ×1 |
| B-8ab15011 | iteration | 4 | B | semantic | 0.00 | 0.00 | 0.50 | 12 | – | – | S-03 ×1, S-01 ×1 |
| B-8ab15011 | iteration | 4 | B | lexical | 0.00 | 0.50 | 0.50 | 7 | – | – | S-03 ×1, S-01 ×1 |
| B-8ab15011 | iteration | 4 | C | fusion | 0.00 | 0.00 | 0.75 | 12 | 12 | – | S-02 ×1 |
| B-8ab15011 | iteration | 4 | C | semantic | 0.00 | 0.00 | 0.75 | 11 | 11 | – | S-02 ×1 |
| B-8ab15011 | iteration | 4 | C | lexical | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×1, S-05 ×1, S-01 ×1, S-02 ×1 |
| B-450c9bdd | awaited call per item | 5 | A | fusion | 0.00 | 0.20 | 0.60 | 6 | 14 | – | S-03 ×1, S-02 ×1 |
| B-450c9bdd | awaited call per item | 5 | A | semantic | 0.20 | 0.40 | 0.60 | 2 | 9 | – | S-03 ×1, S-02 ×1 |
| B-450c9bdd | awaited call per item | 5 | A | lexical | 0.00 | 0.20 | 0.20 | 6 | – | – | S-03 ×2, S-01 ×1, S-02 ×1 |
| B-450c9bdd | awaited call per item | 5 | B | fusion | 0.00 | 0.20 | 0.60 | 7 | – | – | S-03 ×2 |
| B-450c9bdd | awaited call per item | 5 | B | semantic | 0.00 | 0.20 | 0.40 | 7 | – | – | S-03 ×2, S-01 ×1 |
| B-450c9bdd | awaited call per item | 5 | B | lexical | 0.00 | 0.40 | 0.40 | 7 | – | – | S-03 ×2, S-01 ×1 |
| B-450c9bdd | awaited call per item | 5 | C | fusion | 0.00 | 0.20 | 0.60 | 7 | 17 | – | S-03 ×1, S-02 ×1 |
| B-450c9bdd | awaited call per item | 5 | C | semantic | 0.20 | 0.20 | 0.60 | 4 | 17 | – | S-03 ×1, S-02 ×1 |
| B-450c9bdd | awaited call per item | 5 | C | lexical | 0.00 | 0.00 | 0.00 | – | – | – | S-03 ×2, S-05 ×1, S-01 ×1, S-02 ×1 |
| B-a8c0d9f9 | documentId argument | 4 | A | fusion | 0.00 | 0.75 | 1.00 | 8 | 15 | 20 | none |
| B-a8c0d9f9 | documentId argument | 4 | A | semantic | 0.50 | 0.75 | 1.00 | 2 | 16 | – | none |
| B-a8c0d9f9 | documentId argument | 4 | A | lexical | 0.50 | 1.00 | 1.00 | 4 | 9 | 16 | none |
| B-a8c0d9f9 | documentId argument | 4 | B | fusion | 0.00 | 0.75 | 0.75 | 7 | – | – | S-03 ×1 |
| B-a8c0d9f9 | documentId argument | 4 | B | semantic | 0.00 | 0.75 | 0.75 | 6 | – | – | S-03 ×1 |
| B-a8c0d9f9 | documentId argument | 4 | B | lexical | 0.00 | 0.50 | 0.75 | 7 | – | – | S-03 ×1 |
| B-a8c0d9f9 | documentId argument | 4 | C | fusion | 0.25 | 0.25 | 1.00 | 10 | 19 | – | none |
| B-a8c0d9f9 | documentId argument | 4 | C | semantic | 0.50 | 0.75 | 0.75 | 2 | 15 | – | S-03 ×1 |
| B-a8c0d9f9 | documentId argument | 4 | C | lexical | 0.50 | 1.00 | 1.00 | 4 | 10 | – | none |
| B-7f47f6ad | publishedBy argument | 4 | A | fusion | 0.00 | 0.50 | 1.00 | 7 | 17 | – | none |
| B-7f47f6ad | publishedBy argument | 4 | A | semantic | 0.25 | 0.75 | 1.00 | 4 | 16 | – | none |
| B-7f47f6ad | publishedBy argument | 4 | A | lexical | 0.50 | 0.50 | 1.00 | 3 | 13 | – | none |
| B-7f47f6ad | publishedBy argument | 4 | B | fusion | 0.00 | 0.75 | 0.75 | 8 | – | – | S-03 ×1 |
| B-7f47f6ad | publishedBy argument | 4 | B | semantic | 0.00 | 0.25 | 0.75 | 8 | – | – | S-03 ×1 |
| B-7f47f6ad | publishedBy argument | 4 | B | lexical | 0.00 | 0.50 | 0.75 | 7 | – | – | S-03 ×1 |
| B-7f47f6ad | publishedBy argument | 4 | C | fusion | 0.00 | 0.50 | 1.00 | 7 | 19 | – | none |
| B-7f47f6ad | publishedBy argument | 4 | C | semantic | 0.25 | 0.75 | 1.00 | 2 | 18 | – | none |
| B-7f47f6ad | publishedBy argument | 4 | C | lexical | 0.50 | 0.50 | 1.00 | 3 | 14 | – | none |
| B-58534a15 | visibility default | 7 | A | fusion | 0.43 | 0.86 | 0.86 | 2 | 2 | – | human ×1 |
| B-58534a15 | visibility default | 7 | A | semantic | 0.57 | 0.86 | 1.00 | 1 | 4 | 16 | none |
| B-58534a15 | visibility default | 7 | A | lexical | 0.57 | 0.86 | 0.86 | 1 | 4 | – | human ×1 |
| B-58534a15 | visibility default | 7 | B | fusion | 0.00 | 0.43 | 0.43 | 7 | – | – | S-03 ×3, human ×1 |
| B-58534a15 | visibility default | 7 | B | semantic | 0.43 | 0.43 | 0.57 | 3 | 17 | – | S-03 ×2, human ×1 |
| B-58534a15 | visibility default | 7 | B | lexical | 0.00 | 0.43 | 0.43 | 7 | – | – | S-03 ×3, human ×1 |
| B-58534a15 | visibility default | 7 | C | fusion | 0.29 | 0.57 | 0.57 | 4 | 9 | – | S-03 ×2, human ×1 |
| B-58534a15 | visibility default | 7 | C | semantic | 0.43 | 0.57 | 1.00 | 1 | 6 | 16 | none |
| B-58534a15 | visibility default | 7 | C | lexical | 0.43 | 0.57 | 0.57 | 1 | 7 | – | S-03 ×2, human ×1 |

### Expansion by exact revision (limit 20)

| Capability | Relevant | Relevant and absent from default search | Cross-source hits | Cross-source noise | Siblings | Median ms | Unindexed revision |
|---|---|---|---|---|---|---|---|
| memory.cluster | 0/30 | 0 | 0 | 0 | 42 | 7.8 | 0 hits: B-3f355219-40cf-47e7-85ba-5fbc9dfc18f2@2 was not an active head in the graph at commit 9. |
| memory.neighbors | 0/30 | 0 | 0 | 0 | 42 | 17.5 | 0 hits: B-3f355219-40cf-47e7-85ba-5fbc9dfc18f2@2 was not an indexed head at commit 9. |

Refresh 24.2 ms. 9 clusters: S-02 (5), S-07 (2), S-06 (9), S-03 (4), S-01 (5), S-04 (7), S-08 (3), S-05 (6), human (1).
