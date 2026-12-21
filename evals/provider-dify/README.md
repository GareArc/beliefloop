# Pull Request Provider on public pull requests

Real-model check of the Pull Request Provider in [M2](../../docs/modules.md#m2-ingestion) on three merged pull requests of [langgenius/dify](https://github.com/langgenius/dify), which is public under a modified Apache-2.0 license. This folder is separate from the shared publishing-defaults benchmark.

Run it with `bun run eval:provider-dify [sample-id …]`. It needs `docker compose up -d --wait db` and the key of the generation profile, exits with 2 without the key, and makes at most 4 calls per sample. It admits each sample on a database of its own and prints every admitted Belief with the exact bytes its locators cite, the profile and actual model of each call, the problems that led to a repair, and the usage. It judges nothing itself.

| Sample | Pull request | Kind | Base → head (squash merge on `main`) | Captured files |
|---|---|---|---|---|
| `dify-44982` | [#44982](https://github.com/langgenius/dify/pull/44982) | Schema and migration | `a3eaa09d0f09` → `4eef080524ba` | new Alembic migration, `api/models/model.py`, `api/models/workflow.py` (159 diff lines) |
| `dify-48998` | [#48998](https://github.com/langgenius/dify/pull/48998) | Cross-file compatibility fix | `d378466acf7d` → `926cc5583de1` | `api/repositories/file/upload_file_repository.py`, `api/services/knowledge/retrieval/attachments.py` (116 lines) |
| `dify-48906` | [#48906](https://github.com/langgenius/dify/pull/48906) | Bug fix with a specification change | `cca31c33ff6d` → `6038f3ff6d59` | `cli/src/skills/source.ts`, `openspec/specs/cli-session-and-builtins/spec.md` (46 lines) |

[samples.json](samples.json) pins the full SHAs, the files and the coverage text that each capture records. Each `.diff` is the unmodified output of `git diff <base> <head> -- <files>`; test files are left out and the coverage says so. Locators are lines of these files.

## Results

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
