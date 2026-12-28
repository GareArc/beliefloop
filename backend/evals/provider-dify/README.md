# Pull Request Provider on public pull requests

Real-model check of the Pull Request Provider in [M2](../../../docs/modules.md#m2-ingestion) on three merged pull requests of [langgenius/dify](https://github.com/langgenius/dify), which is public under a modified Apache-2.0 license. This folder is separate from the shared publishing-defaults benchmark.

Run it with `bun run eval:provider-dify [sample-id …]`. It needs `docker compose up -d --wait db` and the key of the generation profile, exits with 2 without the key, and makes at most 4 calls per sample. It admits each sample on a database of its own and prints every admitted Belief with the exact bytes its locators cite, the profile and actual model of each call, the problems that led to a repair, and the usage. It judges nothing itself.

| Sample | Pull request | Kind | Base → head (squash merge on `main`) | Captured files |
|---|---|---|---|---|
| `dify-44982` | [#44982](https://github.com/langgenius/dify/pull/44982) | Schema and migration | `a3eaa09d0f09` → `4eef080524ba` | new Alembic migration, `api/models/model.py`, `api/models/workflow.py` (159 diff lines) |
| `dify-48998` | [#48998](https://github.com/langgenius/dify/pull/48998) | Cross-file compatibility fix | `d378466acf7d` → `926cc5583de1` | `api/repositories/file/upload_file_repository.py`, `api/services/knowledge/retrieval/attachments.py` (116 lines) |
| `dify-48906` | [#48906](https://github.com/langgenius/dify/pull/48906) | Bug fix with a specification change | `cca31c33ff6d` → `6038f3ff6d59` | `cli/src/skills/source.ts`, `openspec/specs/cli-session-and-builtins/spec.md` (46 lines) |

These excerpts and their results below are the **historical baseline** of the earlier round and are not rerun. Whole pull requests are in [complete](#complete-pull-requests) below.

[samples.json](samples.json) pins the full SHAs, the files and the coverage text that each capture records. Each `.diff` is the unmodified output of `git diff <base> <head> -- <files>`; test files are left out and the coverage says so. Locators are lines of these files.

## Results of the excerpts (historical baseline)

Profile `standard`, actual model `deepseek/deepseek-flash` from Trace, on the code of this branch. Every token count was reported; no call had unknown usage. Totals are per call.

| Run | Sample | Calls (purpose) | Input (cached) | Output (reasoning) | Total | Result |
|---|---|---|---|---|---|---|
| 1 | dify-48906 | 1 judgment | 2,312 (0) | 8,482 (5,500) | 10,794 | 13 Beliefs |
| 1 | dify-44982 | 1 judgment | 3,948 (896) | 16,000 (12,416) | 19,948 | **failed, `truncated_output`** at the old 16,000-token output limit |
| 1 | dify-48998 | 1 judgment | 3,323 (896) | 16,000 (16,000) | 19,323 | **failed, `truncated_output`**: the limit went to reasoning |
| 2 | dify-48998 | 1 judgment | 3,323 (3,072) | 26,244 (15,342) | 29,567 | 40 Beliefs, at the 40-Belief limit |
| 2 | dify-44982 | 1 judgment + 1 repair | 3,948 + 13,411 | 24,723 + 11,144 | 28,671 + 24,555 | 40 Beliefs, at the limit, after one grounding repair |
| final | dify-44982 | 1 judgment | 3,948 (3,712) | 20,846 (12,079) | 24,794 | 32 Beliefs |
| final | dify-48998 | 1 judgment | 3,323 (3,072) | 23,668 (15,040) | 26,991 | 38 Beliefs |
| final | dify-48906 | 1 judgment | 2,312 (2,176) | 15,148 (11,857) | 17,460 | 14 Beliefs |

In all, 9 calls and 202,103 tokens. Run 2 was made after the output limit was raised to 32,000 tokens; the final run is the whole command on the final code.

**Fidelity.** No claim in the final run states something that the cited lines do not show. Docstrings and comments are reported as what the text states ("The updated docstring states that empty IDs are rejected"), not as facts about the system, because the Provider may only observe. No claim says why the change was made beyond what a comment states, and none rates importance or risk. The method in #48998 whose name lies outside the hunk is called "the UploadFileRepository method shown with parameters `tenant_id` and `file_ids`" rather than given an invented name.

**Completeness.** Lines that no Belief cites, among changed nonblank lines: #48906 0 of 12; #44982 14 of 110, all of them `def` lines, imports, delimiters and two docstring header lines whose values other Beliefs cite; #48998 10 of 57, six of them removed docstring lines whose new wording other Beliefs describe. Removed text is described inconsistently: run 2 described the removed docstring of #48998 as one Belief, the final run described two of its seven lines.

**Atomicity and scope.** #48906 and #48998 split each docstring clause, each hint, each ordering and each filter into its own Belief. #44982 bundles some branches: one Belief covers both dialect branches of `upgrade`, another the whole PostgreSQL branch of `_index_exists`. Every scope names the pull request, its head and the captured files, and says that tests and other code are unknown.

**Grounding.** Every locator in the final run reads back the cited bytes through M1. Locators point at the changed lines or at short ranges with their context, and a modified line is cited as its removed and its added line.

**Failures and limits.**

- Two of nine calls were cut off when reasoning took the whole 16,000-token output limit. The limit is now 32,000 tokens and the Provider budget 100,000 soft tokens per delivery.
- Run 2 stopped at the 40-Belief limit for two of three samples, so it may have left facts out. The final run stayed below it. A diff larger than about 150 lines needs splitting by the Provider, which is not built.
- One of eight extractions needed a grounding repair (#44982 in run 2). Its problems were not recorded then; the command now prints them.
- The cost is high: 17,000 to 29,000 tokens for each pull request, most of it reasoning.
- Each sample ran two or three times. That shows variance in count and in how removed text is treated, but it is no statistic.

## Complete pull requests

Run it with `bun run eval:provider-dify --set complete [sample-id …]`. Each sample is the whole `git diff <base> <head>` of a merged pull request, one Source, one extraction and one atomic admission: nothing is chunked, clipped or summarized. Before any call the command checks that the files the diff holds are exactly the pull request's changed-file inventory (`git diff --name-status`) and that it holds no binary content, and refuses a sample that fails. [complete/samples.json](complete/samples.json) pins the SHAs, the inventory, the captured files, line and byte counts and the coverage text. Nothing is excluded, and none of the three has a binary file.

| Sample | Pull request | Kind | Base → head | Files: inventory = captured | Diff lines | Bytes | Input tokens of the first call |
|---|---|---|---|---|---|---|---|
| `dify-49059-complete` | [#49059](https://github.com/langgenius/dify/pull/49059) | Multi-file feature: configuration, three services, four test files, an env defaults file | `f96173169a4e` → `197a38530dd4` | 10 = 10 | 428 | 19,269 | 7,979 |
| `dify-48934-complete` | [#48934](https://github.com/langgenius/dify/pull/48934) | Substantial single-file refactor | `0c552abc3758` → `1cdda091e4fd` | 1 = 1 | 280 | 12,673 | 5,286 |
| `dify-48066-complete` | [#48066](https://github.com/langgenius/dify/pull/48066) | Large cross-stack fix: Python, two `uv.lock` lockfiles, a JSON fixture, TypeScript end-to-end tests, a spec | `5f2494cc446e` → `b4ccec81857d` | 23 = 23 | 1,483 | 71,517 | 26,685 |

### Effective limits

Checked, not guessed: the provider's pricing page documents a 1M-token context and 384K maximum output for `deepseek-flash` (served by DeepSeek-V4.1-Flash), and a probe of the API accepted `max_tokens` 384,000 and 393,216 and rejected 400,000 with "the valid range of max_tokens is [1, 393216]". The AI SDK adapter states no limit. Lifecycle has no batch-size limit; 200 created revisions are one multi-row insert of a few thousand parameters, far below PostgreSQL's 65,535.

| Limit | Before (`bedb3d7`) | Now |
|---|---|---|
| Beliefs per extraction | 40 | 200, recorded as `ingestion.extraction_limit` in Trace when reached |
| References per Belief | 6 | 12 |
| Output tokens per call | 32,000 | 393,216 (the model's maximum; `maxOutputTokens` in the ports for another profile) |
| Delivery budget | 4 calls, 100,000 soft tokens, 600 s | 4 calls, 500,000 soft tokens, 1,800 s |
| Request size | 256 KiB per profile (`maxRequestBytes`, unchanged) | unchanged; the binding limit on input, about 60,000–80,000 tokens of diff, far below the 1M context. A larger request fails with `invalid_input` before any call |

### Results

Profile `standard`, actual model `deepseek/deepseek-flash` from Trace, the only model and profile used. Every count was reported; no call had unknown usage. Reasoning is part of output. Per call: input (cached) / output (reasoning) / total. Latency is the whole delivery. "Old" runs the code of `bedb3d7` on the same complete input. Runs A, B and C are the final code, C on the branch that joins it with #51; the intermediate runs were made before the last two grounding changes (below) and are kept because they failed.

| Sample | Run | Calls | Usage per purpose | Latency | Result |
|---|---|---|---|---|---|
| 49059 | old | 2 | judgment 7,927 (896) / 22,371 (10,416) / 30,298; repair 18,606 (7,808) / 30,681 (20,053) / 49,287 | 143 s | **failed** `malformed_output`: a quote across a hunk header survived the repair |
| 49059 | intermediate 1 | 2 | judgment 7,927 (896) / 37,596 (18,879) / 45,523; repair 24,237 (7,808) / 18,036 (1,762) / 42,273 | 135 s | **failed**, the same quote |
| 49059 | intermediate 2 | 2 | judgment 7,979 (768) / 21,998 (9,332) / 29,977; repair 19,012 (7,936) / 19,970 (9,011) / 38,982 | 106 s | **failed**: the whole-answer repair fixed it and shifted two other locators by one line |
| 49059 | final A | 2 | judgment 7,979 (7,808) / 22,788 (9,223) / 30,767; repair 20,280 (0) / 1,063 (297) / 21,343 | 69 s | admitted, 46 Beliefs; 2 corrected |
| 49059 | final B | 2 | judgment 7,979 (7,808) / 29,855 (12,747) / 37,834; repair 23,652 (7,808) / 12,369 (11,536) / 36,021 | 121 s | **failed** `malformed_output`: the model copied `"policy_id": "creator-policy"` as `"policy-creator"`, and kept it after being shown the line |
| 49059 | final C | 2 | judgment 7,979 (7,808) / 36,393 (21,406) / 44,372; repair 21,515 (7,808) / 14,740 (14,109) / 36,255 | 144 s | **failed** `malformed_output`: a quote of L288-L290, the lines that run B misquoted, survived the repair |
| 48934 | old | 2 | judgment 5,234 (896) / 18,507 (9,803) / 23,741; repair 12,987 (5,120) / 7,958 (260) / 20,945 | 69 s | admitted, 26 Beliefs |
| 48934 | intermediate 1, 2 | 1 each | 26,661 and 16,445 total | 61 s, 37 s | admitted, 29 and 21 Beliefs |
| 48934 | final A | 1 | judgment 5,286 (5,120) / 14,002 (6,811) / 19,288 | 43 s | admitted, 20 Beliefs |
| 48934 | final B | 1 | judgment 5,286 (5,120) / 22,850 (13,696) / 28,136 | 68 s | admitted, 28 Beliefs |
| 48934 | final C | 1 | judgment 5,286 (5,120) / 23,997 (14,022) / 29,283 | 70 s | admitted, 31 Beliefs |
| 48066 | old | 1 | judgment 26,633 (896) / 32,000 (15,232) / 58,633 | 91 s | **failed** `truncated_output` at the old 32,000-token limit, nothing written |
| 48066 | intermediate 1 | 2 | judgment 26,633 (896) / 45,655 (20,912) / 72,288; repair 49,045 (26,624) / 41,596 (19,370) / 90,641 | 229 s | **failed**: 10 quotes, most joining the removed and added side of a change |
| 48066 | intermediate 2 | 2 | judgment 26,685 (1,024) / 41,004 (15,046) / 67,689; repair 49,796 (26,624) / 39,054 (11,614) / 88,850 | 174 s | **failed**: the whole-answer repair left 11 problems, some new |
| 48066 | final A | 2 | judgment 26,685 (26,496) / 47,086 (18,634) / 73,771; repair 52,991 (1,024) / 16,931 (14,155) / 69,922 | 189 s | admitted, 103 Beliefs; 8 corrected, none withdrawn |
| 48066 | final B | 2 | judgment 26,685 (26,496) / 42,616 (12,230) / 69,301; repair 57,917 (26,624) / 17,718 (12,571) / 75,635 | 162 s | admitted, 102 Beliefs; 12 corrected, none withdrawn |
| 48066 | final C | 2 | judgment 26,685 (26,496) / 46,320 (19,926) / 73,005; repair 50,353 (26,496) / 5,407 (4,397) / 55,760 | 140 s | admitted, 93 Beliefs; 4 corrected, none withdrawn |

On the final code: 9 deliveries, 7 admitted, 2 failed visibly with nothing written, both #49059; 15 calls; 700,693 tokens. No extraction reached 200 Beliefs, so none is saturated, and no call was cut off: the largest output was 47,086 tokens and the largest request 57,917 input tokens.

### Runs with partial acceptance

The Pull Request Provider now omits a Belief that is still not grounded after the repair, instead of failing the delivery, and uses the profile `extraction` (the same model, `deepseek/deepseek-flash`, with a request limit of 1 MiB). Each run is a delivery on a new database.

| Sample | Run | Candidates | Not grounded at first | Corrected | Withdrawn | Rejected | Admitted | Input (cached) / output (reasoning) / total | Latency |
|---|---|---|---|---|---|---|---|---|---|
| 49059 | 1 | 65 | 2 | 2 | 0 | 0 | 65 | 31,338 (15,616) / 34,668 (16,913) / 66,006 | 93 s |
| 49059 | 2 | 83 | 1 | 1 | 0 | 0 | 83 | 35,913 (15,616) / 41,033 (18,194) / 76,946 | 113 s |
| 49059 | 3 | 74 | 2 | 2 | 0 | 0 | 74 | 32,817 (15,744) / 49,000 (29,508) / 81,817 | 144 s |
| 48066 | 1 | 96 | 8 | 8 | 0 | 0 | 96 | 80,789 (53,120) / 59,325 (27,530) / 140,114 | 172 s |

- Every run made two calls, one judgment and one repair, with no unknown usage and no transport retry. The three runs of #49059 used 66,006 to 81,817 tokens, 74,923 on average, and gave 65 to 83 Beliefs, 74 on average.
- **No run needed the partial path**, because each repair corrected everything it was sent. The [unit tests](../../tests/unit/ingestion.test.ts) and an [integration test](../../tests/integration/ingestion.test.ts) with a scripted model cover it, with the misquote of runs B and C.
- The stored Source equals the whole diff in every run, and all 385 citations read back the bytes of their lines.
- **A correct quote does not make a correct claim.** Belief 53 of run 2 claims `'policy_id': 'policy-creator'`, and its own quote of L288-L290 says `"creator-policy"`. Both values occur in this diff. A comparison of every quoted literal in the 318 claims with the cited lines found this one mismatch in 255 literals. The grounding check cannot see it. Building such values in code is deferred work.

**Grounding changes that the complete diffs forced.** Both are checked by unit tests.

- *Quoting one version of the code.* A quote in a diff may follow the code before the change (` ` and `-` lines) or after it (` ` and `+` lines), each a real contiguous text. Before, a quote of the new code across a modified line failed, which caused most problems of #48066. Mixing both versions or skipping an unchanged line still fails.
- *Targeted repair.* A grounding repair now gets the problems and the numbered lines around them, and corrects or withdraws only the Beliefs with a problem; the other Beliefs stay exactly as they were. Before, the repair rewrote the whole answer and introduced new locator errors (intermediate 2). A quote across a hunk header gets a hint that the hunks are separate passages. A repair that answers other Beliefs fails.

**What the grounding check caught.** Locators off by one or more lines; a quote across a hunk header; the hash `…c35a46…` of `uv.lock` copied as `…c35c46…`; and `"creator-policy"` copied as `"policy-creator"`. Each would have admitted a wrong locator or a wrong value. The delivery is atomic, so one such error that survives the repair fails all of it; that happened in two of the nine final deliveries, both #49059.

**Fidelity** (read by hand against the bytes for #49059 run A, #48934 runs A and B and the first 22 and a sample of the rest of #48066 run A). No claim states something that the cited lines do not show. Conditions and negations are kept: "returns immediately when `dify_config.RBAC_ENABLED` is false"; "when `auto_include` is false … calls `try_sync_creator_access_policy_member_bindings`". Defaults are exact: `RBAC_DATASET_AUTO_INCLUDE_WORKSPACE_MEMBERS` default False, the other two True. Removed behavior is described as removed: "removes the prior behavior that, when `RBAC_ENABLED` was true, always called `replace_whitelist` with `automatic_include_workspace_members=True` and always enqueued …"; "the previous conditional guard around `loads` was removed". Comments and docstrings are reported as what the text states. Every claim names its file in its subject, claim or scope (checked by script for all five admitted final runs), and every scope read says that code outside the diff is unknown.

**Coverage and omissions.** Every changed file of every sample has at least one Belief (#48066: 1 to 13 per file; #49059: 3 to 9). Thin spots are test files: a 25-line added test in #48066 has one Belief, and the JSON fixture one. #48934 describes every handler, the new Protocol and the shared helper; its count varies from 20 to 29 between runs, mostly in how many syntax facts are split out.

**Atomicity.** Several Beliefs bundle facts that should be separate: four added imports in one Belief; "removes … the inline lookup, the time-range call, the statistics call and the `dump_response` call" per handler in #48934; description and default of a config field together. Every Belief was `held`; all were `high` except a few `medium` in #48066 run B.

**Limits of this evaluation.** Two final runs per sample show variance but are no statistic. One profile and model only. The old-versus-new comparison varies only the code; old runs could also differ by chance. Raw answers and traces are kept outside git.
