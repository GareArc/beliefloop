# Duplicate Tickets: before and after

The [diagnostic](https://github.com/GareArc/beliefloop/blob/diag/duplicate-tickets/evals/diagnostics/duplicate-tickets/report.md) showed that one conflict led to many Tickets. The final review now compares a question with the open Tickets. This repeats the same development example on the changed runtime and looks at both sides: what still repeats, and what was wrongly held back.

**Development material.** The comparison was tuned on candidates of this very example. It can show that the mechanism works here, and says nothing about unseen material.

## Method, fixed before the first run

- **The same run**: `bun run investigate:demo --out <dir>` with the settings of the reproduction. Both roles on, no flags. Same document, pull requests, comments and conclusion. The script moves the clock past the quiet window.
- **At least two runs**, and every finished one is reported. Nothing is repeated because of its result.
- **Pairs of published questions** in one of the four categories of the diagnostic: A duplicate, B complementary, C independent, D unsupported. *Duplicate* means that one answer settles both.
- **Every suppressed question is read against the Tickets that were published.** It is a *false suppression* if it asks for a decision or a fact that no published Ticket asks for, whatever reason was recorded.
- **Four findings should survive**: the web limit, the web scanner, the mobile limit and the mobile scanner. The diagnostic found them, and they are no target: a run in which the models do not raise one is recorded as such.
- **A second assessor** sees the questions with their reasons and evidence, in random order and without states, groups or this file.
- There is no target number of Tickets.

## Result

Five complete runs on three states of the runtime. **Only the two final ones ran on the frozen runtime.** The wording of the comparison was changed twice because of questions of this example, so the example is no longer blind for it. The scripts were the same apart from the export.

| | Original | Reproduction | early-1 | early-2 | early-3 | **final-1** | **final-2** |
|---|---|---|---|---|---|---|---|
| Runtime | before | before | 629a60d | 629a60d | d2e0e3f | **41eb898** | **41eb898** |
| Questions | 26 | 21 | 19 | 24 | 13 | **30** | **27** |
| Published | 25 | 20 | 11 | 15 | 3 | **11** | **8** |
| about the web client | 13 | 10 | 6 | 9 | 2 | **7** | **5** |
| Suppressed | 1 | 1 | 8 | 9 | 10 | **19** | **19** |
| **Published: same matter as an earlier Ticket** | 17 | 13 | 6 | 9 | 0 | **5** | **3** |
| Published: complementary | 1 | 2 | 1 | 3 | 1 | **1** | **1** |
| Published: unsupported | 3 | 1 | 0 | 0 | 0 | **2** | **0** |
| Published: first of its matter | 4 | 4 | 4 | 3 | 2 | **3** | **4** |
| **False suppressions** | not reviewed | 0 | 0 | 0 | 0 | **2, one finding lost** | **0** |
| Model calls, failed | | 143, 1 | 122, 1 | 147, 2 | 81, 0 | **165, 1** | **144, 4** |
| Known tokens | 1,165,674 | 1,015,797 | 868,670 | 1,095,994 | 645,321 | **1,219,627** | **1,132,310** |
| Calls with unknown tokens | | 1 | 0 | 1 | 0 | **0** | **3** |
| Minutes | | about 10 | 18 | 21 | 12 | **19** | **18** |

All model calls went to `deepseek-flash`. The local embedding model made 215 to 401 calls per run and reports no tokens. The durations are not comparable: the machine was shared, and runs overlapped. Two more runs were stopped before their end, because the wording or the build under them had been replaced. They have no result. One had used 480,948 tokens, and the use of the other was not recorded.

**What got better.** Questions on the same matter as an earlier Ticket fell from 17 and 13 to 5 and 3. In the two final runs 38 of 57 questions were held back, and each held-back question is in [runs.json](runs.json) with its reason.

**What did not:**

- **Duplicates remain.** In final-1 four Tickets ask whether the web scanner can take 50 MB or was assessed for it. The last three were kept because the comparison found one more detail that each asks for.
- **One finding was lost in final-1.** Both questions about the mobile scanner (final-1-20 and final-1-28) were suppressed. The comparison was not the cause: it recorded that no open Ticket asks this. The evidence rule of the final review called them unsupported, because they rested "solely on not having found" an assessment. In the same run it approved four equivalent questions about the web scanner (04, 07, 11, 13). The review does not judge equal evidence equally, as the diagnostic had already seen.
- **Two unsupported questions were published in final-1** (02 and 19). They ask whether a merged setting is deployed, only because nothing says so.
- **early-3 has few Tickets because the models asked less.** Neither role raised a scanner question of its own there. Its three Tickets are no better result than eight.

**Expected findings**

| | early-1 | early-2 | early-3 | final-1 | final-2 |
|---|---|---|---|---|---|
| Web limit | yes | yes | yes | yes | yes |
| Web scanner | yes | yes | not raised | yes | yes |
| Mobile limit | yes | yes | yes | yes | yes |
| Mobile scanner | yes | only inside another question | not raised | **suppressed** | yes |

## Two assessors

The first classification was committed before the second one was read. The second assessor was a separate agent that saw the shuffled questions of the two final runs with their reasons and evidence, and nothing else. It has the same kind of model behind it, so its agreement is weaker evidence than that of a person.

| | final-1 | final-2 |
|---|---|---|
| Pairs of published questions | 55 | 28 |
| Duplicate / complementary / independent / unsupported, first assessor | 8 / 4 / 34 / 9 | 4 / 1 / 23 / 0 |
| The same, second assessor | 10 / 8 / 18 / 19 | 5 / 8 / 15 / 0 |
| Same answer on duplicate or not | 53 of 55 | 27 of 28 |
| Same category | 37 of 55 | 19 of 28 |
| Published and unsupported, first / second | 02, 19 / 02, 19 | none / none |
| False suppressions, first / second | 20, 28 / 20, 28 | none / none |

Where they differ on duplicates, the first assessor called a question complementary because it also asks about deployment, and the second called it a duplicate. By the second assessor 6 and 4 Tickets of the final runs repeat an earlier one. The other differences are about words: the second calls the limit and the scanner of one client complementary, the first independent, and it marks every pair with an unsupported question.

[runs.json](runs.json) holds every question of the five runs, [pairs.json](pairs.json) the first classification of pairs and [second-assessment.json](second-assessment.json) the second one.

# Repeat on the final build of #80

**Written before the first run.** The [review of #80](https://github.com/GareArc/beliefloop/pull/80) changed what may be asked, how evidence is bound and when a check counts as unresolved, so the number of questions may change in either direction. The results above stay as they are.

- **Same method**: the example, script, settings and definitions above. The script now also writes out judgments and the origin of each Source.
- **Two runs**, one after the other, and both are reported, also if one is aborted. No run is repeated because of its result, and there is no target number of Tickets.
- **Build**: one SHA for both runs. A change of the product code after them makes them earlier runs.
- **A reader writes two things about each question**: which matters it asks about, and whether it is unsupported. `bun scripts/duplicates.ts count` derives everything else, the same way for each run and each reader. A second reader works on the shuffled questions without states or results.
- **A question is unsupported** if it rests only on something that was not found. Asking whether the scanner can take a larger file is supported, since a rule names its memory as the reason for the limit. Asking whether a merged setting is deployed, only because nothing says so, is not.

| Reported per run | How |
|---|---|
| Questions, published, suppressed | recorded |
| Published: first of its matter, duplicate, complementary, unsupported. The same for pairs | derived from the reading |
| Incorrect suppressions, and whole findings lost by them | derived: supported, and no Ticket asks for the same |
| Web limit, web scanner, mobile limit, mobile scanner | published, suppressed or not raised |
| Unsupported questions about deployment | published and suppressed |
| Correct evidence on both sides | derived: the premises lead to the line of the change **and** to the line of the rule or the answer. Counted for the proposal and for the approved Ticket |
| Reuse of the human answer | judgments of something else, and questions, that name its Belief by ID |
| Calls, tokens, unknown usage, per model. Duration and USD | recorded, balance of the provider |

**The count was checked on the two final runs above.** From a reading of their 57 questions it repeats every number per Ticket, both false suppressions, the lost finding and all pairs of final-2. In final-1 three pairs differ: 13 against 04, 07 and 11 is complementary here and was called a duplicate, because 13 asks one thing more.

**The new check of evidence finds something in those runs that the report did not say.** Three of the 17 published questions about the four findings miss a line that they need. final-1-15 and final-2-16 ask about the confirmed decision for the mobile app and name only the change as premises, at the proposal and in the approved Ticket. This is the fault that change 2 of the review is about. final-1-13 asks about the limit of the rule and names only the reason for it.

## Result of the repeat

Both runs finished on `f840efe`, whose product code is that of `a17d288`. There were no others.

| | Original | final-1 | final-2 | **pr80-1** | **pr80-2** |
|---|---|---|---|---|---|
| Questions | 26 | 30 | 27 | **43** | **30** |
| Published | 25 | 11 | 8 | **16** | **11** |
| Suppressed | 1 | 19 | 19 | **27** | **19** |
| **Published: same matter as an earlier Ticket** | 17 | 5 | 3 | **12** | **6** |
| Published: complementary | 1 | 1 | 1 | **0** | **0** |
| Published: unsupported | 3 | 2 | 0 | **0** | **1** |
| Published: first of its matter | 4 | 3 | 4 | **4** | **4** |
| **False suppressions** | not reviewed | 2 | 0 | **0** | **0** |
| **Whole findings lost** | not reviewed | mobile scanner | none | **none** | **none** |
| Unsupported deployment questions, published / suppressed | not counted | 2 / 3 | 0 / 0 | **0 / 1** | **1 / 0** |
| Tickets that miss a line they need | not counted | 2 of 9 | 1 of 8 | **1 of 16** | **0 of 10** |
| Judgments of something else that adopt the answer by ID | not counted | not counted | not counted | **21** | **27** |
| Calls to `deepseek-flash`, failed | | 165, 1 | 144, 4 | **184, 2** | **142, 1** |
| Known tokens | 1,165,674 | 1,219,627 | 1,132,310 | **1,513,611** | **1,073,878** |
| of them cached input, other input, output | | 640,512 / 275,249 / 303,866 | 570,496 / 258,758 / 303,056 | **684,416 / 417,028 / 412,167** | **559,104 / 226,625 / 288,149** |
| Calls with unknown tokens | | 0 | 3 | **0** | **0** |
| Minutes | | 19 | 18 | **20** | **14** |
| USD, by the balance | | | | **0.31** | **0.21** |

The local embedding model made 475 and 342 calls and reports no tokens. All four findings, web limit, web scanner, mobile limit and mobile scanner, were published in both runs.

**Better.** The lost finding is back, and nothing was wrongly suppressed. No Ticket names a confirmed decision without citing it any more. One suppressed question, pr80-1-29, still does.

**Worse: duplicates.** 18 of 27 Tickets repeat an earlier one, 67%. It was 8 of 19 in the two earlier final runs and 30 of 45 before there was a comparison. There are fewer Tickets than before the comparison, but as large a part of them is superfluous. Two causes are visible:

- **More is asked.** 73 questions instead of 57, since a demonstrated difference now justifies a question.
- **The comparison lets nuances through.** It held back 43 questions. 17 of the 18 repeats passed it because it named one more detail that the open Ticket leaves open, such as whether the change "was intended or was a mistake", or whether the rule "has already been revised rather than merely whether it will be". Its wording did not change since final-2. The last repeat, pr80-1-09, is a priority question, which is compared with priority Tickets only, on purpose.

**One unsupported question was published**: pr80-2-25 asks whether a deployment or a flag overrides the merged setting, only because nothing says so.

**One Ticket misses a line** ([repaired since](#the-mobile-scanner-again)). pr80-1-35 names the 50 MB limit of the mobile app and cites the rule and the decision, but not the change. The count also marks pr80-1-17. That one is right as it is: it sets the answer against the rule and needs no change, which the expectation does not know.

**Two runs are two observations.** They differ from each other more than the averages do.

**One reader.** The questions of both runs were read in random order without run, state or review, and the reading was committed before the states were opened. Nobody else read them, so there is no second opinion this time. The reader also wrote the earlier first assessment. [runs/](runs) holds every question with its state and evidence, [readings-pr80.json](readings-pr80.json) the reading.

# Replay of the comparison alone

**Why.** 17 of the 18 repeats above passed because the comparison was asked what the open Ticket leaves open, and nearly always found a nuance. It now first says what a complete answer to that Ticket covers, and then which fact, decision, investigation or correction of its own the new question still needs.

**What was run.** 70 of the 73 questions had related open Tickets. The real model compared each of them again with exactly these Tickets, before and after the change. This is no full run: the order, the evidence check and the proposals are those of the recorded runs. The reading decides what repeats. **Development material**: these questions caused the change.

| | Before | **After** |
|---|---|---|
| Repeats held back, of 62 | 45 | **54** |
| Of the 17 that were published after a comparison | 2 | **12** |
| Questions with a matter of their own held back, of 6 | 0 | **0** |

- **Still let through**: pr80-1-12, 16, 24, 28, 38 and 40, pr80-2-09 and 18. 38, 40 and 18 were held back before. pr80-2-09 asks two matters that two Tickets share between them, and one Ticket alone does not answer it.
- **Each of the 15 questions that the comparison held back now and not in the recorded runs was read against its Ticket.** No independent finding would be lost. The closest call is pr80-2-07: it asks whether the scanner can take 50 MB, and its Ticket whether the scanner was adapted for more than 20 MB.
- **One sentence more was tried and dropped.** It told the model that an answer includes what a check found, who decided and what that means for an earlier rule. It held back 56 and 55 of 62 in two replays. Then each question was compared with only those Tickets of its run that ask about other matters. Five of 73 were held back wrongly, four of them by pr80-1-12, which also asks whether something is intended, and one by pr80-2-07. The full answer had grown to include the decision about the limit. The sentence was dropped for that.
- **The harder check on the present wording**: 6 of 75 questions were held back, the 73 and the two that final-1 had lost. All six ask about the web limit, and all six were matched to pr80-1-12. That Ticket asks two things in one: whether the scanner was assessed, and whether the higher limit with this scanner is intended. No Ticket that asks about the scanner alone, or about the other client, held anything back. Whether the six are wrong is open to dispute. If such a double Ticket comes first, a separate question about the limit may not reach people.

[comparisons.json](comparisons.json) holds the 70 answers with the present wording.

# One more run after the change

One complete run on `2ad6edb`, with the present comparison, the lines of a change among the evidence and the new wording about general permissions. Method, example, settings and count are those of the repeat. It was planned as one run and is the only one.

| | pr80-1 | pr80-2 | **pr80-3** |
|---|---|---|---|
| Questions | 43 | 30 | **22** |
| Published | 16 | 11 | **8** |
| Suppressed | 27 | 19 | **14** |
| **Published: same matter as an earlier Ticket** | 12 (75%) | 6 (55%) | **5 (63%)** |
| Published: unsupported | 0 | 1 | **0** |
| False suppressions, whole findings lost by them | 0, 0 | 0, 0 | **0, 0** |
| Findings that were published | 4 of 4 | 4 of 4 | **3 of 4**, nobody asked about the mobile scanner |
| Tickets that miss a side they need | 1 of 16 | 0 of 10 | **0 of 8** |
| Tickets that name a capture without any line of it | 2 of 16 | 0 of 11 | **0 of 8** |
| Judgments of something else that adopt the answer by ID | 21 | 27 | **16** |
| Calls to `deepseek-flash`, failed, with unknown tokens | 184, 2, 0 | 142, 1, 0 | **127, 2, 1** |
| Known tokens | 1,513,611 | 1,073,878 | **1,076,982** |
| of them cached input, other input, output | 684,416 / 417,028 / 412,167 | 559,104 / 226,625 / 288,149 | **514,816 / 232,476 / 329,690** |
| Minutes, USD by the balance | 20, 0.31 | 14, 0.21 | **18, 0.23** |

- **Fewer Tickets, but no smaller part of them repeats.** 5 of 8 are superfluous, before 18 of 27. Part of the drop comes from fewer questions, 22 and not 43 or 30, and one run cannot tell chance from effect.
- **Every later board question that asks only whether a limit is intended or approved was recognized**, 13 of them, for both clients.
- **What still passes is the scanner of the web editor**: pr80-3-06, 10, 11 and 13. 06 and 11 ask two matters in one, which two Tickets share between them, and the comparison looks at one Ticket at a time. 10 and 13 name concurrency or streaming as something of their own.
- **pr80-3-15 is a priority question**, compared with priority Tickets only, on purpose. The board already held pr80-3-14 on the same matter.
- **The mobile scanner was not raised**, so this run says nothing about pr80-1-35. [Its recorded state was investigated again](#the-mobile-scanner-again).

**The reader** was a separate agent that saw the shuffled questions with reasons and premises only, and wrote [readings-pr80-3.json](readings-pr80-3.json) before anybody combined it with the states. It read pr80-3-18, which asks whether the limit was approved although the scanner loads whole files, as a question about the limit. Whoever reads it as a question about the scanner finds a lost finding here.

## The mobile scanner again

pr80-1-35 asks whether the scanner can take 50 MB from the mobile app and says that pull request 46 raised the limit. Its evidence held a reference to that pull request, but to the whole capture. The reference is valid, and nobody gets from it to the changed line. The Belief that states the change was not cited, and no premise led to it.

| Evidence of the Ticket | Recorded in pr80-1 | Now, the same answer replayed with a simulated model |
|---|---|---|
| Upload rules, lines 3 and 4 | yes | yes |
| Confirmed conclusion, line 15 | yes | yes |
| Pull request 46 | whole capture only | whole capture **and L6-L7**: `-max_attachment_mb: 20`, `+max_attachment_mb: 50` |

The replay is `tests/unit/investigation/change-evidence.test.ts`. In addition the real model got the restored records and the same Seed on `2ad6edb`, twice, with one investigation and one final review each. Both times one Ticket came of it. Its public trace leads to L6 and L7 of pull request 46, to L4 of the rules and to the confirmed conclusion, and nothing is missing.

- **Both Tickets ask whether the limit was intended while the scanner still loads whole files**, and not whether the scanner has the capacity. A question about the capacity itself, with the changed line among its evidence, was published twice in [run 5 of the demo](../demo/README.md#runs-with-real-models).
- **In all these live runs the model cited the Belief that states the change by itself.** So the part where code adds the lines is shown by tests only.
- The restored records stand in for the recorded ones: the text of the discussion before the conclusion was left out, and nothing was extracted again.

