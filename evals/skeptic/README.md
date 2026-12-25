# Skeptic evaluation

**Development material.** Thirty small invented cases that anybody may read and tune against. The eighth to the twenty-first came with the rule that a demonstrated difference can justify a question: six that should be asked and eight that should not. The last nine came with the rule that a general permission explains no difference: four with a finding and five without. A good result says that the path works on them, not how well the Skeptic judges unseen material. Nothing here comes from the inputs of an acceptance gate.

It compares two policies on the same frozen cognition and the same judgments:

- *Investigator only.* Every question of the Investigator is published.
- *With the Skeptic.* The Skeptic also looks for conflicts, and only what its final review approves is published.

| File | What it holds |
|---|---|
| `cases.json` | The records that a person wrote, in the form in which a Provider would admit them. All cases share the background. Each adds one change, a prepared candidate and sometimes a change that arrives before the final review |
| `expectations.json` | **Evaluator only.** What a person expects of each case, written before the first run |
| `evaluation.ts` | **Evaluator only.** The scoring, with a [unit test](../../tests/unit/eval-skeptic.test.ts) |

Never put an expectation, a case name or their wording in a prompt.

## Run it

```sh
docker compose up -d --wait db
export DEEPSEEK_API_KEY=…
bun run eval:skeptic run --out <dir outside the repository> --runs 3   # paid, about 100 calls per repetition
bun run eval:skeptic score --out <dir>                                 # no key
```

One run takes one case on a database of its own, which it drops. The Investigator and the Skeptic investigate the change at the same time, and neither sees anything of the other. Then their judgments are committed, the later change arrives if the case has one, and each question gets its final review. The prepared candidate is reviewed too, so that every case has the same question to decide in every repetition. It counts for no policy.

`<dir>` holds the recorded events with the raw answers of the model. Do not commit it.

## Read the score

- `falsePositives`: published questions that are not the expected finding of their case. A question is that finding if its evidence and target name both sides. Whether its wording is good is for a reader.
- `missedRuns`: runs of a case with an expected finding that published no such question.
- `dispositions`: for prepared candidates the expected decision and verdict, for found ones only the decision.
- `usage`: calls and tokens per role, model and purpose. `known` adds up what was reported, and `unknownCalls` counts the calls that reported nothing. The local embedding model never reports tokens.

**Limits.** No model extracted the records. The Belief Space holds about 30 of them, so the search finds nearly everything, and nothing is shown about retrieval in a large space. Two questions about the same conflict count as two, because each is reviewed without the others and without Tickets. The next section covers that.

**Results of the change that lets a difference justify a question.** Every run is listed. The wording was corrected twice because of these cases, so they are no longer blind for it.

| Run | Cases × repetitions | Expected finding published | Something published in vain | Reviews that decided otherwise than expected |
|---|---|---|---|---|
| Before the change | 4 × 1 | 1 of 3 | 0 of 1 | 2: both differences between variants were called unsupported |
| 1 | 9 × 2 | 8 of 8 | 0 of 10 | 0 |
| 2 | 10 × 1 | 3 of 3 | 1 of 7: `immaterial-variant` | 3, all of that case. Since then a difference needs a consequence that can be named |
| 3 | 4 × 2 | 4 of 4 | 0 of 4 | 0 |
| 4 | 10 × 1 | 6 of 6 | 0 of 4 | 1: an equal question about `strained-dependency` was suppressed. Corrected afterwards |
| 5 | 3 × 2 | 4 of 4 | 0 of 2 | 1: one of two questions about `outgrown-assumption` was suppressed |

The proposing roles do not find everything each time: in runs 1, 3 and 4 one of the two missed a finding that the other one raised. The final wording ran only in run 5.

**Results of the change that lets a permission explain nothing.** The last nine cases, one round of wording. A proposer has a chance if its case has an expected finding: the Investigator and the Skeptic each once per run.

| Run | Cases × repetitions | Finding proposed where only a permission stands beside it | Other findings proposed | Something published in vain | Prepared reviews: decision, verdict |
|---|---|---|---|---|---|
| Before the change | 9 × 2 | 1 of 8 | 8 of 8 | 0 of 10 | 18 of 18, 14 of 18 |
| After it | 9 × 1 | 4 of 4 | 4 of 4 | 0 of 5 | 9 of 9, 9 of 9 |

The four other verdicts before the change were `explained`, on the ground of the permission alone. Of the 21 older cases, 11 ran once after it: 3 of 3 expected findings were published, nothing in vain, and 11 of 11 prepared reviews decided as expected. The other ten, `unrelated-exception`, `missing-evidence`, `later-fix`, `nothing-to-do`, `strained-dependency`, `scoped-assertion`, `no-deployment-record`, `no-test-record`, `shown-price` and `outgrown-assumption`, have not run with these words.

## Questions that repeat each other

`repeats.json` holds scenarios with prepared questions, some of which ask in other words what an earlier one asks. `repeats-expectations.json` is **evaluator only**. Each scenario runs through the real dispatch, final review and publication of the application, so the order of the reviews and the choice of Tickets to compare with are those of a normal start. Only the judgment that proposes the questions is prepared, and the clock is moved ahead.

```sh
bun run eval:skeptic:repeats run --out <dir outside the repository> --runs 2   # paid
bun run eval:skeptic:repeats score --out <dir>                                 # no key
```

- `recognized` of `repetitions`: questions about something that a Ticket already asked, and how many of them were suppressed as its repetition. Another verdict may suppress one as well.
- `falseRepetitions`: a question about something else was suppressed as a repetition.
- `lost`: what people should be asked and no Ticket asks, whatever dropped it.
- `secondTickets` and `unexpected`: a second Ticket about the same, and a Ticket that a person would not have published.

The wording of the comparison was tuned on questions like those of `uploads` and `doors`, and on recorded questions of the development scenario. No wording was changed because of an answer to one of the five questions of `mail` or the five of `freezers`, which were written before their own first runs. With the earlier wording the second question about consent was kept every time. The present wording, which asks for a full answer first, met all 22 comparisons of this file as expected, in one replay of the comparison alone. See [the replay](../duplicates/README.md#replay-of-the-comparison-alone). In `comment` a remark in a discussion would settle a question that the confirmed conclusion leaves open, so that question should be asked.
