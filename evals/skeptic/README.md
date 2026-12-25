# Skeptic evaluation

**Development material.** Eighteen small invented cases that anybody may read and tune against. The last eleven came with the rule that a demonstrated difference can justify a question: four that should be asked and seven that should not. A good result says that the path works on them, not how well the Skeptic judges unseen material. Nothing here comes from the inputs of an acceptance gate.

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

**Limits.** No model extracted the records. The Belief Space holds fewer than 30 of them, so the search finds nearly everything, and nothing is shown about retrieval in a large space. Two questions about the same conflict count as two, because each is reviewed without the others and without Tickets. The next section covers that.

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

The wording of the comparison was tuned on questions like those of `uploads` and `doors`, and on recorded questions of the development scenario. Nothing was tuned on `mail`, which was written before its own first run. There the final review keeps the second question about consent every time. In `comment` a remark in a discussion would settle a question that the confirmed conclusion leaves open, so that question should be asked.
