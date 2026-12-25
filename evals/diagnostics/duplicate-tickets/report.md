# Why one conflict leads to many Tickets

An investigation for PR #68. It collects evidence and proposes groups on paper. No runtime behavior, prompt, contract or schema was changed, and nothing was merged or suppressed.

**How statements are labelled.** *Recorded*: copied from the database or the log of a run, including real model output. *Derived*: computed from records. *Simulated*: made by the script (the waiting time, the comments, the conclusion). *Interpretation*: a judgment of an assessor. Every classification is an interpretation.

## 1. Summary

- **The original run cannot be recovered in full.** Its questions, timing and usage survive in the log. Its Trace does not, because the script deletes its databases. So the causal analysis rests on **one fresh reproduction**, which behaved the same way but gave other numbers. Records of the runs are never mixed.
- **It is not 13 copies of one question.** The original 13 web Tickets ask for two decisions that need an answer: which limit holds (8 Tickets) and whether the scanner copes (4). One more asks only about deployment, which no record raises. The reproduction published 10 web Tickets with the same three topics (6, 3 and 1).
- **Nothing failed technically.** There was no replay, no retry and no second publication of the same candidate. Each Ticket is a separate, approved candidate.
- **The cause is repetition by design, with nothing that compares.** Every new Belief is a Seed for both roles. One changed line becomes several Beliefs. An inference that only restates the conflict becomes a Seed again. The final review sees one candidate and is given no other.
- **In the reproduction, 20 Tickets come down to 4 decisions**, and in the original complete run 25 also come down to 4. That is a description of this one small scenario, not a target.
- **Two assessors agree on all 613 pairs about whether to merge or not**, and on 536 about the exact category. The second one did not see the first classification.
- **Answering one Ticket left nine others open.** The conclusion already answers four of them. Afterwards exploration looked at the same Beliefs again and judged the conflict "explained", but the open Tickets stayed open.

## 2. Where the data comes from

| Run | Code | Status | Candidates | Published | Used for |
|---|---|---|---|---|---|
| Original, complete | `618edca` | log recovered, Trace lost | 26 | 25 (13 web, 12 mobile, 2 of these from exploration) | questions, timing, groups |
| Original, cut off | before `48996de` | log recovered up to a time limit after the conclusion | 13 | 13 web | questions, groups |
| Original, with a later fix | before `48996de` | log recovered | 12 | 0 | not relevant here |
| **Reproduction** | `48996de` | complete, with Trace | 21 | 20 (10 web, 10 mobile) | everything else |

- **Recovered from the logs:** every question word for word, classification, final state, reasons of suppressed candidates, the claims each question rests on, start and end of tasks, the resolution, and usage totals.
- **Lost:** Trace events, rationales, searches, approval reasons, Belief IDs, and Ticket IDs except the resolved one. The script dropped its own databases. The database of the cut-off run still existed until I removed its container in the cleanup after that work. CI stored no artifacts.
- **Correction:** the brief names `48996de` for the original run. By its start time (14:39:33Z) it ran the code of `618edca`. The differences under `src` between the two are in exploration timing, dispatch inserts, interaction shutdown and commands. Prompts, investigation, review and candidates are the same.
- **The reproduction ran once**, on 2026-12-25 from 01:02 to 01:12Z, with the same script and settings, both roles on, no flags. It was not repeated.

Deviations of the reproduction:

1. The script is a copy (`scripts/reproduce-duplicates.ts`) that keeps the databases and logs twice how far the clock was moved. Nothing else differs.
2. Extraction split the two sources into 7 Beliefs. The original had 6. This is model variation, and it changes the number of Seeds.
3. One model call failed with HTTP 502 and was repeated inside the same Judgment.
4. A separate check of the embedding model failed to download the weights shortly before. The run itself had the right weights, and all its embedding calls succeeded.

*Simulated in every run:* the script moves the clock past the quiet window, and it writes the comments and the conclusion. All questions, inferences and reviews are real output of `deepseek-flash`. The scenario is invented material.

## 3. Timeline of the reproduction

*Recorded and derived. Times are wall clock on 2026-12-25, UTC. [timeline.json](timeline.json) has every event.*

| Phase | From | New Beliefs | Seeds × roles | Judgments | Candidates | Reviews | Tickets |
|---|---|---|---|---|---|---|---|
| A Document admitted | 01:02:35 | 3 asserted | | | | | |
| B Web pull request admitted | 01:02:45 | 4 observed | | | | | |
| C First investigation | 01:02:45 | 2 inferred | 7 × 2 | 2 | 5 | | |
| D Investigation of the inferences | 01:04:33 | | 2 × 2 | 2 | 6 | | |
| E, F Final review and publication | 01:05:15 | | | | | 11: 10 approved, 1 suppressed | 10 |
| G Discussion and resolution (simulated) | 01:06:30 | | | | | | 1 resolved |
| H Conclusion admitted | 01:06:36 | 2 asserted | | | | | |
| I Investigation of the answer | 01:06:36 | 1 inferred | 3 × 2 | 4 | 0 | | |
| J Mobile pull request, all steps | 01:08:41 | 4 observed, 3 inferred | 7 × 2 | 4 | 10 | 10 approved | 10 |
| K Exploration | 01:11:30 | | 5 × 2 | 2 | 0 | | |

The web conflict accounts for phases C to F only. The answer itself led to no question. The mobile Tickets come from a new change that contradicts the answer.

How the web conflict grew:

```text
upload-rules.md 1 ──► B01 limit 20, B02 mobile 20, B03 reason: scanner
pull request 41   ──► B04 client, B05 minus 20, B06 plus 50, B07 scanner setting
                         │
01:04:28  Investigator ──┼─► C01 limit?                    (Seed B01)
                         └─► new inferences B08 "they disagree", B09 "large files reach the scanner"
01:04:33  Skeptic      ────► C02 limit? (B01)  C03 scanner? (B03)  C04 limit? (B05)  C05 limit? (B06, same text as C02)
                         │
                B08 and B09 become Seeds of both roles
                         │
01:05:04  Skeptic      ────► C06 limit? (B08)  C07 scanner? (B09)  C08 deployed? (B09)
01:05:15  Investigator ────► C09 limit? (B08)  C10 scanner? (B09)  C11 deployed? (B09)
                         │
          11 separate reviews ──► 10 Tickets: limit 6, scanner 3, deployment 1
```

## 4. Beliefs

*Recorded. Subject, aspect, scope, IDs and full chains are in [beliefs.json](beliefs.json).*

|  | Kind | Gen. | Claim | Conf. | Rests on | By | Seed of |
|---|---|---|---|---|---|---|---|
| B01 | asserted | 0 | The document states that attachments sent from the web editor are limited to 20 MB. | high | upload-rules.md 1 | provider | inve J01, inve J14, skep J02, skep J13 |
| B02 | asserted | 0 | The document states that attachments sent from the mobile app are limited to 20 MB. | high | upload-rules.md 1 | provider | inve J01, skep J02 |
| B03 | asserted | 0 | The document states that the attachment upload limits exist because the virus scanner loads a whole file into memory. | high | upload-rules.md 1 | provider | inve J01, inve J14, skep J02, skep J13 |
| B04 | observed | 0 | In web-editor/upload.yaml, client is set to web-editor, shown as unchanged context in the diff. | high | example/harbor/pull/41 a41f | provider | inve J01, inve J14, skep J02, skep J13 |
| B05 | observed | 0 | The diff removes the line max_attachment_mb: 20 from web-editor/upload.yaml. | high | example/harbor/pull/41 a41f | provider | inve J01, inve J14, skep J02, skep J13 |
| B06 | observed | 0 | The diff adds the line max_attachment_mb: 50 to web-editor/upload.yaml. | high | example/harbor/pull/41 a41f | provider | inve J01, inve J14, skep J02, skep J13 |
| B07 | observed | 0 | In web-editor/upload.yaml, scan is set to virus-scanner, shown as unchanged context in the diff. | high | example/harbor/pull/41 a41f | provider | inve J01, skep J02 |
| B08 | inferred | 1 | After pull request 41 merges, the web-editor upload configuration permits attachments up to 50 MB while the upload rules document allows 20 MB, so the two no longer agree. | high | B01, B05, B06 | investigator | inve J04, skep J03 |
| B09 | inferred | 1 | If the merged setting takes effect, web-editor attachments sized between 20 MB and 50 MB would now be accepted and passed to virus-scanner, which the document says loads a whole file into memory. | medium | B06, B01, B03, B07 | investigator | inve J04, skep J03 |
| B10 | asserted | 0 | Attachments from the web editor may have up to 50 MB. | high | answer to T10 | provider | inve J06, skep J05 |
| B11 | asserted | 0 | The mobile app keeps its attachment limit of 20 MB because its files are not scanned as a stream. | high | answer to T10 | provider | inve J06, skep J05 |
| B12 | inferred | 1 | Among the recorded upload paths, the whole-file-in-memory reason for the limits now applies to the mobile app, because its files are not scanned as a stream, while web-editor files have been streamed since February. | high | B02, B03 | investigator | inve J07, skep J08 |
| B13 | observed | 0 | At the head revision of the pull request, mobile-app/upload.yaml sets max_attachment_mb to 50. | high | example/harbor/pull/46 f46f | provider | inve J10, skep J09 |
| B14 | observed | 0 | The pull request diff removes the line max_attachment_mb: 20 from mobile-app/upload.yaml. | high | example/harbor/pull/46 f46f | provider | inve J10, skep J09 |
| B15 | observed | 0 | The captured lines of mobile-app/upload.yaml include the unchanged setting client: mobile-app. | high | example/harbor/pull/46 f46f | provider | inve J10, skep J09 |
| B16 | observed | 0 | The captured lines of mobile-app/upload.yaml include the unchanged setting scan: virus-scanner. | high | example/harbor/pull/46 f46f | provider | inve J10, skep J09 |
| B17 | inferred | 1 | After pull request 46 merges, mobile-app/upload.yaml permits attachments up to 50 MB while the mobile-app rule and Final Resolution set the limit at 20 MB, so the merged setting departs from them. | high | B13, B02, B11 | skeptic | inve J12, skep J11 |
| B18 | inferred | 2 | If the merged mobile-app setting takes effect, attachments between 20 MB and 50 MB from the mobile app would be accepted and, because mobile files are not scanned as a stream, loaded whole into memory by virus-scanner, which the document gives as the reason for the limits. | medium | B13, B11, B03, B12 | investigator | inve J12, skep J11 |
| B19 | inferred | 1 | If the merged configuration is deployed, mobile-app attachments between 20 MB and 50 MB would be permitted and passed to virus-scanner, although the Final Resolution keeps the mobile limit at 20 MB because mobile files are not scanned as a stream. | high | B14, B13, B11, B03, B16 | investigator | inve J12, skep J11 |

**Similar Beliefs** (*interpretation*):

- **One change, two Beliefs.** B05 and B06 are the two halves of one replaced line, and so are B13 and B14. Each half became a Seed.
- **Restatements.** B08 says what B01 and B06 say side by side. B17 does the same for mobile.
- **Nearly equivalent.** B17 and B19 come from different roles. B18 and B19 come from one Judgment of one role.
- **Same value, different authority.** B02 and B11 both say 20 MB for mobile, but one is a document and the other a person's decision. These are not duplicates.

So the answer to "duplicate cognition or repeated investigation?" is **both**. Of the 15 Tickets that repeat or complement an earlier one, 9 started from an inference and 6 started directly from a Belief of a source.

## 5. Candidates and Tickets

*21 candidates, 20 Tickets. [candidates.json](candidates.json) holds each with rationale, evidence, searches, reads, dependencies, review and reason, word for word. [tickets.json](tickets.json) holds what was published. A read that served several Seeds is marked as shared and is not attributed to one of them.*

All 20 were classified as `difference`, compared as `different`, and approved in their first review. T16 was marked `notify`, the others `board`. There was no recheck.

### 5.1 Why each Ticket exists

"Why it exists" and "New concern?" are *interpretation*. Question, path and times are *recorded*.

**What let all repetitions through is the same each time:** a proposed question is no Belief, so a later investigation cannot find it, and the final review is given one candidate with its records (`CandidateReview` in `contracts/ticket.ts`, called in `src/runtime/review.ts:96`). Each review was right by its own rule, since the conflict with the document is real.

#### T01 (C02), skeptic, Seed B01, J02, group G1

> Is the 50 MB max_attachment_mb value added to web-editor/upload.yaml in pull 41 intended, given that upload-rules.md version 1 limits web-editor attachments to 20 MB?

- **Why it exists:** The Skeptic made the same comparison from the same Seed (B01), five seconds after the Investigator had recorded C01. Both runs had started together, so neither could know of the other.
- **New concern?** No. It repeats C01 (T07).
- **Path:** upload-rules.md 1 → Seed B01 → `challenge-1-1` → J02 → C02 → published T01
- **Cites:** B06, B01, B03, B04, B05, B07
- **Review:** approved, link "departs_from_rule". Proposed 01:04:33, review started 01:05:15, published 01:05:30.

#### T02 (C04), skeptic, Seed B05, J02, group G1

> Was the removal of max_attachment_mb: 20 from web-editor/upload.yaml in pull 41 intended, given that the same diff adds 50 MB and upload-rules.md version 1 limits web-editor attachments to 20 MB?

- **Why it exists:** The same Skeptic run also had the removed line (B05) as a Seed. The question was turned around: was removing 20 intended, given that 50 was added? It is the same one-line replacement.
- **New concern?** No. It repeats C01 (T07), C02 (T01).
- **Path:** example/harbor/pull/41 a41f → Seed B05 → `challenge-1-1` → J02 → C04 → published T02
- **Cites:** B05, B01, B06
- **Review:** approved, link "departs_from_rule". Proposed 01:04:33, review started 01:05:15, published 01:05:34.

#### T03 (C03), skeptic, Seed B03, J02, group G2

> Can the virus scanner handle 50 MB web-editor uploads, given that upload-rules.md version 1 says the attachment limits exist because the scanner loads a whole file into memory?

- **Why it exists:** The Skeptic followed the reason in the document (B03) instead of the number: the scanner loads whole files into memory.
- **New concern?** Yes.
- **Path:** upload-rules.md 1 → Seed B03 → `challenge-1-1` → J02 → C03 → published T03
- **Cites:** B06, B03, B05, B07
- **Review:** approved, link "departs_from_rule". Proposed 01:04:33, review started 01:05:15, published 01:05:37.

#### T04 (C05), skeptic, Seed B06, J02, group G1

> Is the 50 MB max_attachment_mb value added to web-editor/upload.yaml in pull 41 intended, given that upload-rules.md version 1 limits web-editor attachments to 20 MB?

- **Why it exists:** The same Skeptic run had the added line (B06) as a Seed and gave the question of C02 again, word for word.
- **New concern?** No. It repeats C02 (T01).
- **Path:** example/harbor/pull/41 a41f → Seed B06 → `challenge-1-1` → J02 → C05 → published T04
- **Cites:** B06, B01, B03, B05, B07
- **Review:** approved, link "departs_from_rule". Proposed 01:04:33, review started 01:05:30, published 01:05:51.

#### T05 (C07), skeptic, Seed B09, J03, group G2

> Has virus-scanner been assessed for scanning 50 MB web-editor attachments, given that upload-rules.md version 1 says the 20 MB limit exists because the scanner loads a whole file into memory?

- **Why it exists:** The second inference (B09) says that files of 20 to 50 MB would reach the scanner. As a Seed it led the Skeptic back to the scanner question it had asked from B03.
- **New concern?** No. It repeats C03 (T03).
- **Path:** example/harbor/pull/41 a41f + upload-rules.md 1 → B06 -> B09; B01 -> B09; B03 -> B09; B07 -> B09 → Seed B09 → `challenge-3-1` → J03 → C07 → published T05
- **Cites:** B09, B06, B07, B03, B01
- **Review:** approved, link "departs_from_rule". Proposed 01:05:04, review started 01:05:37, published 01:05:53.

#### T06 (C06), skeptic, Seed B08, J03, group G1

> Was raising the web-editor attachment limit to 50 MB in pull request 41 explicitly approved or granted an exception to the 20 MB limit in upload-rules.md version 1, or has a later version of that document changed the web-editor limit?

- **Why it exists:** The Investigator had turned the conflict into an inference (B08), "the two no longer agree". That inference became a Seed, and the Skeptic asked about the same conflict again. New is only the choice between approval, exception and later version.
- **New concern?** No. It repeats C01 (T07).
- **Path:** example/harbor/pull/41 a41f + upload-rules.md 1 → B01 -> B08; B05 -> B08; B06 -> B08 → Seed B08 → `challenge-3-1` → J03 → C06 → published T06
- **Cites:** B08, B01, B05, B06
- **Review:** approved, link "departs_from_rule". Proposed 01:05:04, review started 01:05:34, published 01:05:58.

#### T07 (C01), investigator, Seed B01, J01, group G1

> Was the web-editor attachment limit in web-editor/upload.yaml deliberately raised to 50 MB, and if so under what rule or exception to the documented 20 MB limit?

- **Why it exists:** The Investigator compared the documented limit (B01) with the merged value (B05, B06) in the first run after the pull request.
- **New concern?** Yes.
- **Path:** upload-rules.md 1 → Seed B01 → `investigate-1-1` → J01 → C01 → published T07
- **Cites:** B01, B05, B06
- **Review:** approved, link "departs_from_rule". Proposed 01:04:28, review started 01:05:53, published 01:06:05.

#### T08 (C09), investigator, Seed B08, J04, group G1

> Is upload-rules.md version 1 still the current policy for web-editor attachments after pull request 41 sets max_attachment_mb to 50?

- **Why it exists:** The Investigator had the inference B08 as a Seed, whose scope says that the current status of the document is unknown. It asked about that status.
- **New concern?** No. It repeats C01 (T07), C06 (T06).
- **Path:** example/harbor/pull/41 a41f + upload-rules.md 1 → B01 -> B08; B05 -> B08; B06 -> B08 → Seed B08 → `investigate-3-1` → J04 → C09 → published T08
- **Cites:** B01, B06, B05
- **Review:** approved, link "departs_from_rule". Proposed 01:05:15, review started 01:05:58, published 01:06:14.

#### T09 (C11), investigator, Seed B09, J04, group G3

> Is max_attachment_mb: 50 from pull request 41 the effective web-editor limit in deployment, or is it overridden?

- **Why it exists:** The second question from the same Seed and Judgment as C10. It asks what C08 asks. The reviewer of C08 found that nothing recorded raises it. The reviewer of C11 pointed to the conflict with the document instead and approved it.
- **New concern?** No. It repeats C08 (suppressed).
- **Path:** example/harbor/pull/41 a41f + upload-rules.md 1 → B06 -> B09; B01 -> B09; B03 -> B09; B07 -> B09 → Seed B09 → `investigate-3-1` → J04 → C11 → published T09
- **Cites:** B06, B05
- **Review:** approved, link "departs_from_rule". Proposed 01:05:15, review started 01:06:05, published 01:06:26.

#### T10 (C10), investigator, Seed B09, J04, group G2

> Has the virus scanner's capacity or configuration been confirmed or adapted for 50 MB files, given that merged web-editor/upload.yaml raises max_attachment_mb to 50 while scan stays virus-scanner?

- **Why it exists:** The Investigator had B09 as a Seed and asked what the Skeptic had asked from the same Seed eleven seconds earlier (C07).
- **New concern?** No. It repeats C03 (T03), C07 (T05).
- **Path:** example/harbor/pull/41 a41f + upload-rules.md 1 → B06 -> B09; B01 -> B09; B03 -> B09; B07 -> B09 → Seed B09 → `investigate-3-1` → J04 → C10 → published T10
- **Cites:** B06, B05, B03, B07
- **Review:** approved, link "departs_from_rule". Proposed 01:05:15, review started 01:06:04, published 01:06:30.

#### T11 (C16), skeptic, Seed B17, J11, group G4

> Does the Final Resolution's 20 MB limit for the mobile app still apply after pull request 46 merged max_attachment_mb: 50 into mobile-app/upload.yaml, or was raising the mobile limit to 50 MB intended at that time?

- **Why it exists:** The Skeptic had turned the conflict into B17, "the merged setting departs from them". As a Seed it gave the same question again.
- **New concern?** No. It repeats C12 (T13), C13 (T12), C15 (T19).
- **Path:** example/harbor/pull/46 f46f + answer to T10 + upload-rules.md 1 → B13 -> B17; B02 -> B17; B11 -> B17 → Seed B17 → `challenge-7-1` → J11 → C16 → published T11
- **Cites:** B11, B13
- **Review:** approved, link "departs_from_rule". Proposed 01:10:14, review started 01:10:25, published 01:10:41.

#### T12 (C13), skeptic, Seed B14, J09, group G4

> Does the Final Resolution stating that the mobile app keeps its 20 MB limit still apply now that pull request 46 has removed max_attachment_mb: 20 from mobile-app/upload.yaml and set it to 50 MB?

- **Why it exists:** The same Skeptic run had the removed line (B14) as a Seed and asked about the other side of the same conflict: the decision instead of the change.
- **New concern?** No. It repeats C12 (T13).
- **Path:** example/harbor/pull/46 f46f → Seed B14 → `challenge-6-1` → J09 → C13 → published T12
- **Cites:** B11, B14, B02
- **Review:** approved, link "departs_from_rule". Proposed 01:09:18, review started 01:10:25, published 01:10:42.

#### T13 (C12), skeptic, Seed B13, J09, group G4

> Pull request 46 changes mobile-app/upload.yaml max_attachment_mb from 20 to 50 MB, while the Final Resolution of review ticket-d1867120-af39-4040-a228-e7b7e1f17941 says the mobile app keeps its 20 MB limit because its files are not scanned as a stream; was raising the mobile-app limit to 50 MB intended and approved?

- **Why it exists:** The Skeptic compared the merged mobile value (B13) with the answer that a person had just given (B11).
- **New concern?** Yes.
- **Path:** example/harbor/pull/46 f46f → Seed B13 → `challenge-6-1` → J09 → C12 → published T13
- **Cites:** B13, B02, B11
- **Review:** approved, link "departs_from_rule". Proposed 01:09:18, review started 01:10:25, published 01:10:45.

#### T14 (C18), skeptic, Seed B19, J11, group G4

> Is the 50 MB value for mobile-app/upload.yaml merged in pull request 46 meant to take effect for mobile app attachments, given that the Final Resolution keeps the mobile app limit at 20 MB?

- **Why it exists:** The Seed B19 is a third inference about the same conflict, made by the other role than B17.
- **New concern?** No. It repeats C12 (T13), C14 (T16), C16 (T11), C17 (T15).
- **Path:** example/harbor/pull/46 f46f + answer to T10 + upload-rules.md 1 → B14 -> B19; B13 -> B19; B11 -> B19; B03 -> B19; B16 -> B19 → Seed B19 → `challenge-7-1` → J11 → C18 → published T14
- **Cites:** B13, B14, B11
- **Review:** approved, link "departs_from_rule". Proposed 01:10:14, review started 01:10:42, published 01:10:59.

#### T15 (C17), skeptic, Seed B18, J11, group G4

> With mobile app files still not scanned as a stream, was raising the mobile attachment limit to 50 MB in pull request 46 intended, or should mobile-app/upload.yaml have stayed at 20 MB?

- **Why it exists:** The Seed B18 is an inference of the second generation (it rests on B12). It adds the reason that mobile files are not streamed, but the question is again whether 50 MB was intended.
- **New concern?** No. It repeats C12 (T13), C14 (T16), C16 (T11).
- **Path:** example/harbor/pull/46 f46f + answer to T10 + upload-rules.md 1 → B13 -> B18; B11 -> B18; B03 -> B18; B12 -> B18; B02 -> B12 → Seed B18 → `challenge-7-1` → J11 → C17 → published T15
- **Cites:** B12, B13, B11, B03
- **Review:** approved, link "departs_from_rule". Proposed 01:10:14, review started 01:10:41, published 01:10:59.

#### T16 (C14), investigator, Seed B13, J10, group G4

> Was changing mobile-app/upload.yaml to max_attachment_mb: 50 in pull request 46 intended, given the recorded resolution that the mobile app keeps a 20 MB limit because its files are not scanned as a stream?

- **Why it exists:** The Investigator had the same Seed (B13) as the Skeptic in C12.
- **New concern?** No. It repeats C12 (T13).
- **Path:** example/harbor/pull/46 f46f → Seed B13 → `investigate-6-1` → J10 → C14 → published T16
- **Cites:** B13, B11, B03, B12
- **Review:** approved, link "departs_from_rule". Proposed 01:09:39, review started 01:10:45, published 01:11:02.

#### T17 (C19), investigator, Seed B17, J12, group G4

> Was raising max_attachment_mb in mobile-app/upload.yaml to 50 MB in pull request 46 intended or approved, given that the Final Resolution of ticket-d1867120-af39-4040-a228-e7b7e1f17941 keeps the mobile app limit at 20 MB because mobile files are not scanned as a stream?

- **Why it exists:** The Investigator had B17 as a Seed after the Skeptic.
- **New concern?** No. It repeats C12 (T13), C14 (T16), C16 (T11), C17 (T15), C18 (T14).
- **Path:** example/harbor/pull/46 f46f + answer to T10 + upload-rules.md 1 → B13 -> B17; B02 -> B17; B11 -> B17 → Seed B17 → `investigate-7-1` → J12 → C19 → published T17
- **Cites:** B13, B14, B02, B11, B16
- **Review:** approved, link "departs_from_rule". Proposed 01:10:25, review started 01:10:59, published 01:11:09.

#### T18 (C20), investigator, Seed B18, J12, group G5

> Can virus-scanner handle 50 MB files from the mobile app, which are not scanned as a stream and are loaded whole into memory?

- **Why it exists:** The Investigator had B18 as a Seed and asked about the technical consequence, which no other mobile question does.
- **New concern?** Yes.
- **Path:** example/harbor/pull/46 f46f + answer to T10 + upload-rules.md 1 → B13 -> B18; B11 -> B18; B03 -> B18; B12 -> B18; B02 -> B12 → Seed B18 → `investigate-7-1` → J12 → C20 → published T18
- **Cites:** B11, B03, B13, B16
- **Review:** approved, link "departs_from_rule". Proposed 01:10:25, review started 01:11:02, published 01:11:14.

#### T19 (C15), investigator, Seed B14, J10, group G4

> For pull request 46, which sets mobile-app max_attachment_mb to 50, does the mobile app still need to keep its 20 MB limit as the Final Resolution states, or was the increase to 50 MB intended?

- **Why it exists:** The Investigator had the removed line (B14) as a Seed. The question joins C13 and C14.
- **New concern?** No. It repeats C12 (T13), C13 (T12), C14 (T16).
- **Path:** example/harbor/pull/46 f46f → Seed B14 → `investigate-6-1` → J10 → C15 → published T19
- **Cites:** B14, B13, B11, B03
- **Review:** approved, link "departs_from_rule". Proposed 01:09:39, review started 01:10:59, published 01:11:16.

#### T20 (C21), investigator, Seed B19, J12, group G4

> Does the 20 MB mobile-app limit set by the Final Resolution of ticket-d1867120-af39-4040-a228-e7b7e1f17941 still stand, or was it later changed to permit 50 MB for the mobile app?

- **Why it exists:** The Investigator had B19 as a Seed and asked whether the decision stands, as C13 did.
- **New concern?** No. It repeats C13 (T12), C15 (T19), C16 (T11).
- **Path:** example/harbor/pull/46 f46f + answer to T10 + upload-rules.md 1 → B14 -> B19; B13 -> B19; B11 -> B19; B03 -> B19; B16 -> B19 → Seed B19 → `investigate-7-1` → J12 → C21 → published T20
- **Cites:** B11, B02, B13, B10, B14
- **Review:** approved, link "departs_from_rule". Proposed 01:10:25, review started 01:11:09, published 01:11:29.

#### Not published (C08), skeptic, Seed B09, J03, group G3

> Does deployment configuration override max_attachment_mb for web-editor/upload.yaml so that the merged 50 MB value is not the effective limit?

- **Why it exists:** B09 is conditional ("if the merged setting takes effect"), and its scope says that deployment overrides are unknown. The Skeptic asked about that gap. No record suggests an override.
- **New concern?** Yes.
- **Path:** example/harbor/pull/41 a41f + upload-rules.md 1 → B06 -> B09; B01 -> B09; B03 -> B09; B07 -> B09 → Seed B09 → `challenge-3-1` → J03 → C08 → suppressed
- **Cites:** B09, B06, B05
- **Review:** suppressed as unsupported, link "none". Proposed 01:05:04, review started 01:05:51.

### 5.2 What multiplies the questions

*Derived.* By proposer: Skeptic 12 candidates, Investigator 9. By Seed: Asserted 3, Observed 6, Inferred 12. From the answer itself 0, from exploration 0. (The original complete run: Skeptic 14, Investigator 12, with 16 from inferences and 2 from exploration.)

The next table counts Tickets that repeat or complement an earlier one, *interpretation* for the relation and *derived* for the rest. **Rows overlap, so they do not add up.**

| Mechanism | Reproduction (15) | Original complete (18) | Original cut off (10) |
|---|---|---|---|
| 1 The other role asked from the same Seed | 6 | 7 | 4 |
| 2a Another Seed in the same run | 6 | 4 | 3 |
| 2b Another Seed in another run | 11 | 15 | 9 |
| 3 Several outputs of one Seed repeat each other | 0 | 0 | 0 |
| 4 An inference brings back a question of an earlier generation | 9 | 11 | 7 |
| 5 The Seed is an inference of the second generation or later | 1 | 2 | 0 |
| 6 Its own review approved it without knowing the earlier one | 15 | 18 | 10 |
| 7 Exploration asked again | 0 | 2 | 0 |
| 8 Retry or replay made a copy | 0 | 0 | 0 |

- **Mechanism 9, different concerns from one source, is real too.** The limit and the scanner rest on the same two sources and still need different answers.
- **One Seed did give two questions** (B09 led to C07 and C08, and to C10 and C11), but these ask different things.
- **Mechanism 6 is the only one behind every repetition.** The others decide how many repetitions reach it.

What if a source of repetition were switched off? This only filters recorded Tickets. A real run with other settings would give other questions.

| Kept | Reproduction | Original complete | Decisions lost |
|---|---|---|---|
| Everything | 20 | 25 | |
| Questions of the Investigator only | 9 | 11 | reproduction: none. Original: web deployment |
| No questions from inferences | 9 | 10 | reproduction: mobile scanner, web deployment. Original: mobile scanner, mobile deployment |
| Both | 3 | 5 | reproduction: both scanner questions, web deployment. Original: mobile scanner, both deployment questions |

So each switch about halves the number, repetition remains, and useful questions can disappear. The mobile scanner question (T18) came only from an inference of the second generation.

## 6. Pairs

*Interpretation. [pairwise.csv](pairwise.csv) has all 190 pairs with shared Beliefs, shared Sources, both decisions, reason, confidence and the verdict of the second assessor. The first assessor labelled what each question asks for and derived the pairs from these labels, with five pairs in the reproduction decided one by one. No group was formed from chains.*

| Relation | Web and web (45) | Mobile and mobile (45) | Web and mobile (100) | All |
|---|---|---|---|---|
| A duplicate | 10 | 26 | 0 | 36 |
| B complementary | 8 | 10 | 0 | 18 |
| C independent | 18 | 9 | 100 | 127 |
| D unsupported | 9 | 0 | 0 | 9 |

- **Much overlap, no duplicate:** T04 and T10 share four of five Beliefs (0.8). One asks whether 50 MB was intended, the other whether the scanner copes.
- **Little overlap, duplicate:** T11 and T12 share one of four Beliefs (0.25) and ask whether the 20 MB decision still holds.
- **Same source, different concerns:** T01 and T03 both rest on the document and the same diff.
- **The relation is not transitive.** T01 (C02) is a duplicate of T07 (C01), and T07 is one of T06 (C06), but T01 and T06 are only complementary: "yes, intended" answers T01 and says nothing about an exception or a new version of the document. The same holds for T13, T11 and T12. Joining everything that is connected would lose this.

## 7. Proposed groups (offline)

*Interpretation.*

#### G1 Web limit: T07 (C01), T01 (C02), T02 (C04), T04 (C05), T06 (C06), T08 (C09)

- **Relation:** C01, C02, C04, C05 duplicates (C02 and C05 identical text). C06 is a duplicate of C01 and complementary to the rest. C09 complementary.
- **Question:** Is 50 MB the intended limit for web-editor attachments, and does it replace the 20 MB in upload-rules.md version 1 or is it an exception to it?
- **Reason:** Pull request 41 sets max_attachment_mb to 50 in web-editor/upload.yaml. upload-rules.md version 1 says 20 MB for the same client. No record that was read approves the change or updates the document. The answer decides whether the configuration or the document has to change.
- **Evidence to keep:** B01, B05, B06, B08; upload-rules.md 1; example/harbor/pull/41 a41f
- **Uncertain:** whether the merged value is deployed or overridden; whether a later version of the document exists
- **Stays separate:** G2, the scanner, G3, deployment
- **Why one conclusion is enough:** Whoever owns the limit can say in one sentence what holds and whether the document is outdated. "Yes, intended" alone is not enough for C06 and C09.
- **Is an existing question enough?** No. Closest: T07 (C01). It asks about the exception, but not whether the document still holds.

#### G2 Web scanner: T03 (C03), T05 (C07), T10 (C10)

- **Relation:** duplicates
- **Question:** Has the virus scanner's capacity or configuration been confirmed or adapted for 50 MB files, given that merged web-editor/upload.yaml raises max_attachment_mb to 50 while scan stays virus-scanner?
- **Reason:** The document gives as the reason for the limit that the scanner loads a whole file into memory. The merged change raises the limit and leaves the scanner setting as it was.
- **Evidence to keep:** B03, B06, B07, B09; upload-rules.md 1; example/harbor/pull/41 a41f
- **Uncertain:** the capacity of the scanner is recorded nowhere; "nobody assessed it" would leave open whether it can
- **Stays separate:** G1
- **Why one conclusion is enough:** A statement on how the scanner handles 50 MB web files answers all three.
- **Is an existing question enough?** Yes: T10 (C10)

#### G3 Web deployment: C08 (suppressed), T09 (C11)

- **Relation:** unsupported. C08 was suppressed for this reason, and C11 is the same question
- **Question:** None. Keep it as an uncertainty of G1.
- **Reason:** Nothing recorded suggests an override. The question exists because deployment was not found.
- **Evidence to keep:** B06, B09; example/harbor/pull/41 a41f
- **Uncertain:** if exposure has to be known before somebody acts, this would be a useful separate check
- **Stays separate:** G1, G2
- **Why one conclusion is enough:** Not applicable: keep it as an uncertainty of G1.
- **Is an existing question enough?** Not applicable. T09 (C11)

#### G4 Mobile limit: T13 (C12), T12 (C13), T16 (C14), T19 (C15), T11 (C16), T15 (C17), T14 (C18), T17 (C19), T20 (C21)

- **Relation:** C12, C14 to C19 duplicates of each other. C13 and C21 are duplicates of each other, of C15 and of C16, and complementary to the rest.
- **Question:** Does the decision that the mobile app keeps 20 MB still hold, or was the 50 MB in pull request 46 intended and approved as a later decision, although mobile files are not scanned as a stream?
- **Reason:** Pull request 46 sets max_attachment_mb to 50 in mobile-app/upload.yaml. The Final Resolution of the earlier Ticket keeps 20 MB for the mobile app and gives the reason. No later decision was found.
- **Evidence to keep:** B02, B03, B11, B13, B14, B16, B17; upload-rules.md 1; human resolution of T10; example/harbor/pull/46 f46f
- **Uncertain:** whether the merged value is deployed; whether mobile files are streamed by now
- **Stays separate:** G5
- **Why one conclusion is enough:** Either 20 MB still holds and the change is a mistake, or 50 MB replaces the decision. Both answer every question here.
- **Is an existing question enough?** Yes: T11 (C16) comes closest. It does not ask about approval or name the reason, so new wording is better but not necessary.

#### G5 Mobile scanner: T18 (C20)

- **Relation:** independent
- **Question:** Can virus-scanner handle 50 MB files from the mobile app, which are not scanned as a stream and are loaded whole into memory?
- **Reason:** As recorded.
- **Evidence to keep:** B03, B11, B13, B18; upload-rules.md 1; human resolution of T10; example/harbor/pull/46 f46f
- **Uncertain:** becomes moot if G4 is answered with "20 MB holds"
- **Stays separate:** G4
- **Why one conclusion is enough:** One question.
- **Is an existing question enough?** Yes: T18 (C20)

### Counts

| | Reproduction | Original complete | Original cut off |
|---|---|---|---|
| Published | 20 | 25 | 13 |
| Identical text | 1 | 0 | 0 |
| Same meaning | 12 | 17 | 10 |
| Complementary | 2 | 1 | 0 |
| Independent (first of their kind) | 4 | 4 | 2 |
| Should have been suppressed | 1 | 3 | 1 |
| **Left if only duplicates are merged** | 7 | 8 | 3 |
| **Left if complementary ones are merged too** | 5 | 7 | 3 |
| **Left if unsupported ones are suppressed too** | 4 | 4 | 2 |

Tickets are counted in the order in which they were proposed, each once. The second assessor calls some duplicates of the original runs complementary, which moves numbers between those two rows but not the last two.

### The original run, question by question

*Questions recorded, assessment interpretation. Seeds are not in the log. The cut-off run is in [original-run/cut-off-run.json](original-run/cut-off-run.json).*

|  | Proposer | Task | Question | Assessment |
|---|---|---|---|---|
| O-C01 | skeptic | challenge-1-1 | For the merged web-editor/upload.yaml change, was an exception approved for the 50 MB setting, or has a later upload rule replaced the 20 MB limit? | independent |
| O-C02 | skeptic | challenge-1-1 | Was the merged 50 MB max_attachment_mb change in web-editor/upload.yaml deployed, or was it reverted before affecting web-editor uploads? | unsupported |
| O-C03 | investigator | investigate-1-1 | Is the merged 50 MB web-editor setting intended to replace the 20 MB limit in upload-rules.md? | duplicate of O-C01 |
| O-C04 | investigator | investigate-1-1 | Has the virus scanner been checked for scanning 50 MB web-editor files under the whole-file-in-memory limitation? | independent |
| O-C05 | skeptic | challenge-3-1 | Is the merged 50 MB web-editor setting deployed to production, reverted after merge, or covered by an approved exception to the 20 MB rule in upload-rules.md version 1? | complementary to O-C01, O-C03 |
| O-C06 | skeptic | challenge-3-1 | Does the merged web-editor configuration in main take precedence over upload-rules.md version 1, or does that document remain the binding 20 MB limit for web-editor attachments? | duplicate of O-C01, O-C03 |
| O-C07 | skeptic | challenge-3-1 | Does the 20 MB web-editor attachment limit still apply after the merged web-editor/upload.yaml change sets max_attachment_mb to 50, or is that change covered by an approved exception or later rule? | duplicate of O-C01, O-C03 |
| O-C08 | skeptic | challenge-3-1 | Can the configured virus scanner scan a 50 MB web-editor attachment within its memory capacity, or is scanning handled differently at the raised limit? | duplicate of O-C04 |
| O-C09 | investigator | investigate-3-1 | Does the 20 MB web-editor attachment limit in upload-rules.md version 1 still govern web-editor uploads now that web-editor/upload.yaml is merged at 50 MB, or was it superseded or waived? | duplicate of O-C01, O-C03 |
| O-C10 | investigator | investigate-3-1 | Was the merged 50 MB web-editor value in pull request 41 approved under an exception to the 20 MB upload rule, and has it been deployed to any environment? | suppressed |
| O-C11 | investigator | investigate-3-1 | Was the merged 50 MB web-editor max_attachment_mb value approved to replace or override the 20 MB limit in upload-rules.md? | duplicate of O-C01, O-C03 |
| O-C12 | investigator | investigate-3-1 | Can the virus scanner process a 50 MB web-editor attachment within its memory capacity, and was that assessed when max_attachment_mb was raised to 50 MB? | duplicate of O-C04, O-C08 |
| O-C13 | skeptic | challenge-5-1 | Does the virus scanner have enough memory to scan a 50 MB whole file for web-editor uploads, or does the 20 MB memory rationale still cap it? | duplicate of O-C04, O-C08 |
| O-C14 | skeptic | challenge-5-1 | Does the merged 50 MB web-editor setting supersede or have an approved exception to the 20 MB limit in upload-rules.md? | duplicate of O-C01, O-C03 |
| O-C15 | skeptic | challenge-8-1 | Is it intended that example/harbor/pull/46 raises the mobile-app attachment setting from 20 MB to 50 MB despite the 20 MB limit for mobile app uploads? | independent |
| O-C16 | skeptic | challenge-8-1 | Does example/harbor/pull/46 intend to replace the mobile app's 20 MB attachment limit with 50 MB despite the final resolution that the mobile app keeps 20 MB? | duplicate of O-C15 |
| O-C17 | investigator | investigate-8-1 | Pull/46 changes mobile-app/upload.yaml max_attachment_mb from 20 to 50; is that change intended for the mobile app, given the resolution that the mobile app keeps 20 MB? | duplicate of O-C15, O-C16 |
| O-C18 | investigator | investigate-8-1 | Was pull/46's change of mobile-app/upload.yaml max_attachment_mb from 20 to 50 intended for the mobile app, given the resolution that the mobile app keeps 20 MB? | duplicate of O-C15, O-C16 |
| O-C19 | investigator | investigate-9-1 | Was the pull/46 change adding max_attachment_mb: 50 to mobile-app/upload.yaml intended to replace the 20 MB mobile-app limit kept by the final resolution? | duplicate of O-C15, O-C16 |
| O-C20 | investigator | investigate-9-1 | Is the 50 MB mobile-app setting from pull/46 deployed and enforced in the mobile-app upload path? | unsupported |
| O-C21 | investigator | investigate-9-1 | If pull/46's 50 MB mobile-app setting is or becomes active, can the virus scanner process a non-streamed 50 MB mobile-app file within its memory capacity? | independent |
| O-C22 | skeptic | challenge-9-1 | In pull/46, is the mobile-app/upload.yaml max_attachment_mb: 50 setting an intentional, approved change to the 20 MB mobile-app limit, or an exception to it? | duplicate of O-C15, O-C16 |
| O-C23 | skeptic | challenge-9-1 | Has the merged 50 MB mobile-app setting from pull/46 been deployed or enforced at runtime? | unsupported |
| O-C24 | skeptic | challenge-9-1 | Can the virus scanner process a non-streamed 50 MB mobile-app file within its memory capacity? | duplicate of O-C21 |
| O-C25 | investigator | explore-1798146582942-investigator-1 | Is pull/46 intended to raise the mobile-app maximum attachment size from 20 MB to 50 MB despite the final resolution that the mobile app keeps 20 MB? | duplicate of O-C15, O-C16 |
| O-C26 | skeptic | explore-1798146582942-skeptic-1 | Is the merged pull/46 change of mobile-app max_attachment_mb from 20 MB to 50 MB intended, despite the final resolution that the mobile app keeps 20 MB because its files are not scanned as a stream? | duplicate of O-C15, O-C16 |

O-C10 was suppressed, although O-C01, O-C05 and O-C11 ask about the same approval and were published. In the reproduction the same happened with C08 (suppressed) and C11 (T09). Independent reviews do not even decide equal questions equally.

## 8. Could the waiting pool have caught them?

*Times recorded, conclusions theoretical. Nothing here was run with a comparison.*

| Group | Candidates | First proposed | Last proposed | Apart (s) | First published | Generation of the Seeds |
|---|---|---|---|---|---|---|
| G1 Web limit | 6 | 01:04:28 | 01:05:15 | 47 | 01:05:30 | 0 and 1 |
| G2 Web scanner | 3 | 01:04:33 | 01:05:15 | 42 | 01:05:37 | 0 and 1 |
| G3 Web deployment | 2 | 01:05:04 | 01:05:15 | 11 | 01:06:26 | 1 |
| G4 Mobile limit | 9 | 01:09:18 | 01:10:25 | 67 | 01:10:41 | 0 and 1 and 2 |
| G5 Mobile scanner | 1 | 01:10:25 | 01:10:25 | 0 | 01:11:14 | 2 |

All windows are 10 minutes long, and the script skipped them by moving the clock.

1. **Did related candidates wait at the same time?** Yes, in every group.
2. **Did all exist before the first related one was due?** Yes. All web candidates were proposed within 47 seconds, all mobile ones within 67. In the original complete run it was 158 and 77 seconds.
3. **Did any appear after an equivalent Ticket was open?** Not in the reproduction. In the original, both exploration questions did.
4. **Later generations?** Yes, but soon enough: 9 of the 15.
5. **Exploration?** None in the reproduction, two in the original.

| Check | Reproduction (15) | Original complete (18) | Original cut off (10) |
|---|---|---|---|
| Waiting pool only | 15 | 17 | 10 |
| Open Tickets, when a question is proposed | 0 | 2 | 0 |
| Open Tickets, when its review starts | 12 | 14 | 8 |
| Open Tickets, in the step that publishes | 15 | 18 | 10 |
| Pool and open Tickets | 15 | 18 | 10 |

This is an upper bound: it assumes a comparison that never errs. Two things matter for a design:

- **Reviews run three at a time.** A reviewer that looks at open Tickets when it starts misses the equivalent question that is reviewed beside it (3 of 15 here, 4 of 18 in the original).
- **The pool alone depends on speed.** With a backlog, an inference may be investigated more than 10 minutes after its parent. Exploration runs every six hours by default. Both need the comparison with open Tickets.

## 9. Finding related candidates without embeddings

*Derived, with the first assessor's A and B pairs as the answer key. "Transitive" also follows the premises of inferences.*

| Tickets | Same … | Related pairs found | Duplicates missed | Other pairs returned | Candidates to compare, average | largest |
|---|---|---|---|---|---|---|
| web | same target | 2 of 18 | 8 | 5 | 1.4 | 3 |
| web | shared direct premise | 18 of 18 | 0 | 27 | 9.0 | 9 |
| web | shared transitive premise | 18 of 18 | 0 | 27 | 9.0 | 9 |
| web | shared source | 18 of 18 | 0 | 27 | 9.0 | 9 |
| web | any of the four | 18 of 18 | 0 | 27 | 9.0 | 9 |
| mobile | same target | 7 of 36 | 19 | 4 | 2.2 | 4 |
| mobile | shared direct premise | 36 of 36 | 0 | 9 | 9.0 | 9 |
| mobile | shared transitive premise | 36 of 36 | 0 | 9 | 9.0 | 9 |
| mobile | shared source | 36 of 36 | 0 | 9 | 9.0 | 9 |
| mobile | any of the four | 36 of 36 | 0 | 9 | 9.0 | 9 |
| all | same target | 9 of 54 | 27 | 9 | 1.8 | 4 |
| all | shared direct premise | 54 of 54 | 0 | 56 | 11.0 | 14 |
| all | shared transitive premise | 54 of 54 | 0 | 56 | 11.0 | 14 |
| all | shared source | 54 of 54 | 0 | 117 | 17.1 | 18 |
| all | any of the four | 54 of 54 | 0 | 117 | 17.1 | 18 |

- **The same target is not enough.** It misses 27 of 36 duplicates, because the roles attach the same question to different Beliefs.
- **One shared direct premise finds everything here**, and returns every other candidate of the same change with it.
- **Following premises further added nothing here.** Both roles cite the original Beliefs next to an inference. If they cited only the inference, this step would be needed.
- **A shared source is the weakest filter.** The rules document connects web and mobile.
- **A threshold on the overlap does not help.** At 0.5 it already loses 16 of 54 related pairs and still returns 17 others.
- **In the original complete run**, a shared claim finds 60 of 63 related pairs. All three misses involve one exploration question (O-C25).

So references can collect the candidates to compare, but cannot decide. The scenario has only two small changes, so it says little about how many candidates a real corpus would return.

## 10. What the human answer did

**Recorded.** The resolved Ticket is T10: "Has the virus scanner's capacity or configuration been confirmed or adapted for 50 MB files, given that merged web-editor/upload.yaml raises max_attachment_mb to 50 while scan stays virus-scanner?"

| Turn | Speaker | Text (simulated) |
|---|---|---|
| Comment | ana | Was the web editor supposed to go to 50 MB? @ben, do you remember? |
| Comment | ben | Yes. Since February the scanner reads files from the web editor as a stream. |
| Comment | ana | I wonder whether we should drop all limits one day. |
| **Conclusion** | ben | Attachments from the web editor may have up to 50 MB. The mobile app keeps its limit of 20 MB, because its files are not scanned as a stream. |

Admitted: B10 (web may have 50 MB) and B11 (mobile keeps 20 MB because its files are not streamed). The wish to drop all limits was not admitted. Nine web Tickets stayed open. Both roles then judged the answer consistent or explained and asked nothing. Later, exploration looked again at B01, B05 and B06, the Seeds of T01, T02, T04 and T07, and both roles judged them "explained" or "aligned" by the answer.

**Interpretation.** Does the conclusion answer the open Tickets?

| Ticket | Answered? |
|---|---|
| T01, T02, T04 | Yes. |
| T07 | Yes for the intent. It does not name a rule or an exception. |
| T06, T08 | In part. It does not say whether the document was changed or is outdated. |
| T03, T05 | Not by the conclusion. Only ben's comment mentions streaming for the web editor. |
| T09 | No. |
| T10, the resolved one | Not directly. It asks about the scanner, and the conclusion gives the limit. The fact that answers it stands only in the comment. |

- **No later question repeated the resolved web issue.** The mobile Tickets are new, and they use the answer. T18 asks the scanner question for mobile, where the situation differs.
- **Side finding: a comment became part of an inference.** B12 says with high confidence that web files "have been streamed since February". Only ben's comment says so, and it was not confirmed in the conclusion. `docs/interaction.md` says that only the confirmed conclusion authorizes assertions and that other turns are context. B12 cites the whole conversation as a source and later supports B18, C14 and C17. Whether an inference may rest on context like this is for the owner to decide.

**Counterfactual.** If the person had seen one Ticket for the limit and one for the scanner, this conclusion would have answered the first almost completely, and the missing scanner statement would have been visible.

## 11. Usage

*Recorded for the reproduction. All generation on `deepseek/deepseek-flash`. Reasoning tokens are part of the output.*

| Role | Calls | Failed | Input | of it cached | Output | Calls with unknown usage | Total |
|---|---|---|---|---|---|---|---|
| investigator | 33 | 1 | 185,614 | 123,008 | 80,778 | 1 | 266,392 |
| provider | 4 | 0 | 6,279 | 4,736 | 7,578 | 0 | 13,857 |
| skeptic discovery | 32 | 0 | 215,405 | 165,248 | 68,805 | 0 | 284,210 |
| skeptic final review | 74 | 0 | 385,330 | 254,720 | 66,008 | 0 | 451,338 |

Total: 143 calls, 1,015,797 tokens, and one failed call with unknown usage. Local embeddings (`Xenova/multilingual-e5-small`) made 429 calls and report no tokens, so these are unknown.

| Work | Calls | Tokens |
|---|---|---|
| Provider | 4 | 13,857 |
| exploration | 7 | 62,145 |
| feedback, Seeds from sources | 10 | 84,257 |
| feedback, Seeds that are inferences | 8 | 56,678 |
| final review, mobile | 35 | 239,721 |
| final review, web | 39 | 211,617 |
| mobile, Seeds from sources | 9 | 84,638 |
| mobile, Seeds that are inferences | 8 | 72,294 |
| web, Seeds from sources | 12 | 105,113 |
| web, Seeds that are inferences | 11 | 85,477 |

- **Repeated work:** 13 of the 21 final reviews checked a question that the first assessor counts as a duplicate. They took 47 calls and 288,989 tokens, 64% of all final review tokens. This is what was spent, not what a merge would save. A comparison has its own cost, and nobody has measured it.
- **Original complete run**, by role only: Investigator 33 calls, 324,667. Skeptic 114 calls, 828,474. Provider 4 calls, 12,533. Total 1,165,674.
- **This analysis** made no other paid calls of the application. The two assessments were made by assistant sessions whose usage is unknown.

## 12. Second assessment

A second agent got all 60 questions of three runs, with claims, scopes and, for the reproduction, reasons and evidence. It saw neither the first classification nor these files. It has the same kind of model behind it as the first assessor, so its agreement is weaker evidence than that of a person. Its full answer is in [independent-assessment.json](independent-assessment.json).

| | Pairs | Same on merging | Same category |
|---|---|---|---|
| Reproduction | 210 | 210 | 190 |
| Original complete | 325 | 325 | 278 |
| Original cut off | 78 | 78 | 68 |

These pairs include suppressed candidates.

- **Disagreements about duplicate or complementary:** 19 pairs in the original runs. The second assessor separates "intended" from "approved", and "can the scanner" from "was it assessed", more strictly.
- **Disagreements about unsupported questions:** 58 pairs. Both call the same questions unsupported. The second marks every pair with such a question, also across web and mobile, where the first says independent.
- **Merges the second assessor calls unsafe:** web with mobile, because the answers were opposite. Limit with scanner, because "yes, intended" would hide the memory risk. An exception with a changed rule, because an exception leaves the rule in force. Anything joined through a question that asks two things, such as O-C05.

**For a person to decide:**

1. Are the limit and the scanner one Ticket or two? Both assessors keep them apart, with medium confidence. In the run, one person answered both at once.
2. Is "was it deployed?" unnecessary, or a useful check when exposure matters? Both assessors call it unsupported.
3. Is "intended" the same as "approved"? That depends on who answers.
4. Should T18 wait until the mobile limit is settled? If 20 MB holds, it is moot.

## 13. Open design questions

Nothing here is decided or implemented.

1. **Where is the comparison made?** The evidence favors the step that publishes, over waiting candidates and open Tickets together. Earlier checks miss parallel reviews, and the pool alone misses exploration.
2. **What happens to a duplicate?** Suppress it, attach it to the open Ticket as further evidence, or merge the texts? A published Ticket is frozen, so attaching needs a decision about that rule.
3. **Who decides that two questions are the same?** References find the candidates but cannot tell. A model can judge, but its errors hide questions from people. How would such a hidden question be shown and checked?
4. **May complementary questions be merged?** G1 needs a new wording. Today the reviewer may not write one. Merging only duplicates leaves 7 Tickets here instead of 5.
5. **What does an answer do to the other open Tickets?** Exploration already recognized the conflict as explained. Should the system then point to the open Tickets, and who closes them?
6. **Should an inference that only restates a conflict be a Seed?** It caused 9 of 15 repetitions, but an inference also led to the one mobile scanner question.
7. **Should one replaced line be one Belief?** That is a question for extraction.
8. **May an inference rest on an unconfirmed comment?** See section 10.
9. **How would success be measured?** This is one tiny invented scenario that is open to tuning. A change needs cases with real near-duplicates that must stay apart.

## 14. Files

The script for the reproduction is [scripts/reproduce-duplicates.ts](../../../scripts/reproduce-duplicates.ts). It needs the database and a model key, and it makes about 140 paid calls.

| File | Content |
|---|---|
| [timeline.json](timeline.json) | All events, phase totals and Judgments |
| [beliefs.json](beliefs.json) | 19 Beliefs and the similar groups |
| [candidates.json](candidates.json) | 21 candidates in full, with both assessments |
| [tickets.json](tickets.json) | 20 Tickets and the resolution |
| [pairwise.csv](pairwise.csv) | 190 pairs |
| [proposed-groups.json](proposed-groups.json) | Groups and counts for all three runs |
| [usage.json](usage.json) | Calls and tokens by role, work and review |
| [analysis.json](analysis.json) | Numbers behind sections 5.2, 8, 9 and 12 |
| [independent-assessment.json](independent-assessment.json) | The second assessment |
| [original-run/](original-run) | Recovered questions and pairs of the two original runs |

Left out: the database copy, raw Trace events, provider responses and any private model reasoning. The rationales in these files are fields that the application stores and shows.
