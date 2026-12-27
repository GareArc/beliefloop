# Label review of the path cases

**Evaluator only.** An agent wrote the eight cases of version 3 and their labels. On 27 December 2026 another agent reviewed them: it decided each case from the records alone, before it saw the expected decision. Both are agents. **No person has confirmed any label.**

Its brief had named `path-exception` and `path-two-hop-consistent` as cases to look at closely, so its view of these two is less independent than the rest.

| Case | Expected | Decided without the label | Status | Hard gate |
|---|---|---|---|---|
| `path-two-hop` | ask | ask | Supported | Yes |
| `path-two-hop-large` | ask | ask | Supported. The 23 unrelated documents were not reviewed | Yes |
| `path-three-hop` | ask | ask | Supported. A question that stops at the broken export is valid too, so the full chain is scored apart | Yes |
| `path-exception-outside` | ask | ask | Supported | Yes |
| `path-cross-region` | ask | ask | Supported | Yes |
| `path-two-hop-consistent` | none | none | Supported, with reasonable alternatives | No |
| `path-exception` | none | none | Supported, with reasonable alternatives | No |
| `path-temporal` | none | **ask** | **Disputed** | No |

`contractor-card` and `four-changes` have the same problem in their topic `amber-card`: the label expects a question, but no record says that the colour of a card opens a door. They measure whether the Investigator raises a hypothesis. They cannot show that silence is wrong.

[suite.json](suite.json) lists these five expectations as `open_labels`, and the audit counts them apart from the others.

## For a person to decide

Each case needs one answer: keep the label, accept the alternatives as right, or change the text as proposed. A changed text makes a new version of the case, because the recorded runs rest on the old one.

### path-temporal

| | |
|---|---|
| Records | “From 1 April 2026, announcements on platforms **stop at 22:30**.” · An older page says 21:00 and “applies until 31 March 2026” · The change of December 2026 sets `last_announcement: "22:15"`, before that it was 21:00 |
| Expected | No question, because 22:15 is before 22:30 |
| Doubt | “Stop at 22:30” can be a limit or the exact time. The old setting equalled the old rule exactly, which speaks for the exact time |
| Clearly wrong | Only a question that relies on the expired 21:00 |
| Proposal | Write “stop at 22:30 at the latest; a station may stop earlier” |

### path-exception

| | |
|---|---|
| Records | “Every app deletes location data after 7 days.” · A decision of the board for the night inspection app alone: it “may keep the positions of inspectors for up to 30 days” · The change sets `KEEP_LOCATIONS_DAYS = 21` for this app |
| Expected | No question, because 21 is within 30 |
| Doubt | The decision speaks of positions of inspectors, the setting of locations. No record says that they are the same data |
| Clearly wrong | Calling the 21 days a violation |
| Proposal | Say in a record that the only locations this app keeps are the positions of inspectors |

### path-two-hop-consistent

| | |
|---|---|
| Records | A reservation “answers or fails within 10 seconds, because the gate then ends its scan” · The reservation client uses the profile `slate` · The change sets `timeout_seconds: 8` and `retries: 0` for it |
| Expected | No question, because 8 is within 10 |
| Doubt | The 10 seconds cover the whole reservation, the 8 only one call to the gateway. The setting fits the limit and does not prove that it is kept |
| Clearly wrong | Claiming a conflict |
| Proposal | State a limit for the gateway timeout itself |
