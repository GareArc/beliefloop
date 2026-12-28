# separation

Written by scripts/experiment-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price. Intervals are 95% bootstrap intervals over whole cases.

Code: 1c71782c965e4a51c1381774c0680eebc44f845d, 0db8bc6af35e4e4a5dcf17df648aab20d7683b09. Reference: `together@product`. Runs that broke before the first model call and are left out: 0.

## Quality

| Arm | Runs | Pass | Partial | Fail | Reader | Right decision | Missed questions | Needless questions | Paths found | in part | Required evidence opened | cited | All of it opened | Pass of these | Pass without open labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| together@product | 24 | 46/64 | 5 | 13 | 0 | 51 | 9/30 | 3/22 | 12/26 | 5 | 63/82 | 54/82 | 33/48 | 30/33 | 46/64 |
| gather-each-low@adjusted | 24 | 51/64 | 9 | 4 | 0 | 60 | 4/30 | 0/22 | 14/26 | 9 | 70/82 | 67/82 | 37/48 | 35/37 | 51/64 |
| gather-each-low@product | 24 | 38/64 | 6 | 20 | 0 | 44 | 14/30 | 5/22 | 7/26 | 4 | 53/82 | 41/82 | 28/48 | 22/28 | 38/64 |
| gather-each@product | 24 | 33/64 | 6 | 24 | 1 | 39 | 16/30 | 6/22 | 6/26 | 6 | 54/82 | 41/82 | 24/48 | 19/24 | 33/64 |
| gather-low@product | 24 | 45/64 | 7 | 12 | 0 | 52 | 8/30 | 4/22 | 11/26 | 7 | 68/82 | 56/82 | 34/48 | 29/34 | 45/64 |
| gather@product | 24 | 47/64 | 7 | 10 | 0 | 53 | 7/30 | 2/22 | 13/26 | 7 | 70/82 | 61/82 | 38/48 | 32/38 | 47/64 |
| shared-each-low | 24 | 55/64 | 4 | 5 | 0 | 59 | 4/30 | 1/22 | 18/26 | 5 | 72/82 | 69/82 | 40/48 | 39/40 | 55/64 |

## Tokens, cost and time per run

| Arm | Calls | Input | of it cached | Output | Reasoning, mean | median | min | max | SD | P95 | Visible | Cost ¢, mean | SD | P95 | ¢ without cache | ¢ per pass | One after the other s | At once s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| together@product | 4.4 | 35,805 | 23,173 | 20,811 | 17,815 | 18,184 | 7,493 | 25,836 | 5,173 | 25,370 | 2,995 | 1.445 | 0.306 | 1.854 | 1.786 | 0.754 | 101 | 101 |
| gather-each-low@adjusted | 8.9 | 87,673 | 71,493 | 17,578 | 14,199 | 13,797 | 7,041 | 20,805 | 3,662 | 19,305 | 3,379 | 1.319 | 0.248 | 1.677 | 2.370 | 0.621 | 70 | 70 |
| gather-each-low@product | 6.6 | 47,800 | 37,339 | 12,829 | 10,456 | 9,367 | 6,116 | 17,643 | 3,106 | 16,719 | 2,373 | 0.938 | 0.206 | 1.283 | 1.487 | 0.592 | 49 | 49 |
| gather-each@product | 6.5 | 47,075 | 36,843 | 15,967 | 13,532 | 13,604 | 9,023 | 20,003 | 2,859 | 18,292 | 2,436 | 1.123 | 0.190 | 1.437 | 1.664 | 0.816 | 60 | 60 |
| gather-low@product | 4.8 | 39,985 | 26,597 | 14,651 | 11,649 | 11,521 | 5,902 | 18,821 | 3,278 | 17,010 | 3,003 | 1.088 | 0.208 | 1.406 | 1.479 | 0.580 | 69 | 69 |
| gather@product | 4.7 | 39,712 | 27,147 | 19,960 | 17,021 | 17,009 | 3,917 | 25,504 | 5,237 | 25,087 | 2,939 | 1.394 | 0.336 | 1.855 | 1.793 | 0.712 | 104 | 104 |
| shared-each-low | 10.2 | 116,954 | 99,957 | 21,040 | 17,136 | 16,478 | 9,603 | 27,386 | 4,121 | 26,113 | 3,903 | 1.547 | 0.238 | 2.051 | 3.017 | 0.675 | 87 | 87 |

## Completion

| Arm | Complete runs | Lost Seeds | Answers cut off | Repairs | Units at the token limit | Failed units | Questions per run |
|---|---:|---:|---:|---:|---:|---:|---:|
| together@product | 22/24 | 8/110 | 1 | 1 | 22/24 | 1 | 1.5 |
| gather-each-low@adjusted | 24/24 | 0/110 | 0 | 3 | 5/24 | 0 | 1.7 |
| gather-each-low@product | 23/24 | 1/110 | 0 | 3 | 24/24 | 0 | 1.5 |
| gather-each@product | 21/24 | 4/110 | 0 | 2 | 24/24 | 0 | 1.5 |
| gather-low@product | 23/24 | 1/110 | 0 | 3 | 24/24 | 0 | 1.6 |
| gather@product | 22/24 | 9/110 | 1 | 1 | 22/24 | 1 | 1.7 |
| shared-each-low | 24/24 | 0/110 | 0 | 4 | 19/24 | 0 | 1.8 |

## Paired with `together@product`

Ratios below 1 are less than the reference.

| Arm | Pairs | Cases | Left out, other evidence | Reasoning | Output | Cost | Cost without cache | Time | Better | Worse | Better, firm labels | Worse, firm labels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| gather-each-low@adjusted | 24 | 12 | 0 | 0.80 (0.67–0.95) | 0.84 (0.73–0.97) | 0.91 (0.81–1.03) | 1.33 (1.21–1.45) | 0.69 (0.61–0.79) | 10 | 3 | 10 | 3 |
| gather-each-low@product | 24 | 12 | 0 | 0.59 (0.50–0.67) | 0.62 (0.54–0.69) | 0.65 (0.58–0.72) | 0.83 (0.76–0.91) | 0.48 (0.43–0.54) | 2 | 12 | 2 | 12 |
| gather-each@product | 24 | 12 | 0 | 0.76 (0.65–0.89) | 0.77 (0.67–0.88) | 0.78 (0.69–0.87) | 0.93 (0.85–1.02) | 0.59 (0.52–0.68) | 4 | 17 | 4 | 17 |
| gather-low@product | 24 | 12 | 0 | 0.65 (0.56–0.77) | 0.70 (0.62–0.80) | 0.75 (0.68–0.84) | 0.83 (0.76–0.90) | 0.68 (0.59–0.79) | 4 | 4 | 4 | 4 |
| gather@product | 24 | 12 | 0 | 0.96 (0.81–1.12) | 0.96 (0.84–1.09) | 0.96 (0.85–1.08) | 1.00 (0.90–1.10) | 1.03 (0.90–1.15) | 9 | 6 | 9 | 6 |
| shared-each-low | 24 | 12 | 0 | 0.96 (0.81–1.16) | 1.01 (0.88–1.17) | 1.07 (0.96–1.20) | 1.69 (1.53–1.86) | 0.86 (0.74–1.00) | 13 | 3 | 13 | 3 |

## Pass by category

| Category | together@product | gather-each-low@adjusted | gather-each-low@product | gather-each@product | gather-low@product | gather@product | shared-each-low |
|---|---:|---:|---:|---:|---:|---:|---:|
| competing-directions | 1/4 | 1/4 | 1/4 | 0/4 | 2/4 | 1/4 | 3/4 |
| conflict | 6/8 | 6/8 | 6/8 | 5/8 | 6/8 | 7/8 | 8/8 |
| cross-repository | 13/24 | 16/24 | 7/24 | 5/24 | 11/24 | 15/24 | 19/24 |
| cross-scope | 4/4 | 4/4 | 3/4 | 3/4 | 4/4 | 3/4 | 4/4 |
| direct | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| distractors | 15/20 | 17/20 | 13/20 | 10/20 | 15/20 | 16/20 | 18/20 |
| exception | 7/10 | 10/10 | 6/10 | 7/10 | 7/10 | 9/10 | 9/10 |
| false-association | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| first-hit-misleads | 3/4 | 4/4 | 3/4 | 0/4 | 3/4 | 4/4 | 4/4 |
| human review | 2/2 | 2/2 | 2/2 | 1/2 | 2/2 | 2/2 | 2/2 |
| indirect | 12/26 | 14/26 | 7/26 | 6/26 | 11/26 | 13/26 | 18/26 |
| insufficient | 12/12 | 12/12 | 12/12 | 10/12 | 12/12 | 11/12 | 12/12 |
| interference | 3/6 | 5/6 | 3/6 | 2/6 | 3/6 | 4/6 | 5/6 |
| limit | 1/2 | 0/2 | 1/2 | 0/2 | 1/2 | 0/2 | 1/2 |
| multi-hop | 6/14 | 8/14 | 3/14 | 1/14 | 5/14 | 5/14 | 8/14 |
| needless-question | 18/22 | 21/22 | 15/22 | 15/22 | 18/22 | 19/22 | 21/22 |
| related-seeds | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| shared-evidence | 4/4 | 4/4 | 3/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| similar-entities | 20/24 | 24/24 | 18/24 | 20/24 | 22/24 | 22/24 | 23/24 |
| temporal | 12/12 | 12/12 | 10/12 | 8/12 | 12/12 | 11/12 | 12/12 |
| two-hop | 8/16 | 10/16 | 5/16 | 6/16 | 8/16 | 11/16 | 13/16 |
| unrelated-seeds | 11/18 | 10/18 | 9/18 | 6/18 | 8/18 | 8/18 | 11/18 |
