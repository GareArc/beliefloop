# Binding the screens to the API

For the owner of `web/src/features`, `web/src/components` and `web/src/styles`. The client, the hooks and a harness exist, so a screen needs no route, no schema and no `fetch`. [api.md](api.md) lists every operation with an example. A client outside of this repository uses the [generated TypeScript types](../openapi/README.md) instead. [Issue #37](https://github.com/GareArc/beliefloop/issues/37) holds the review of the prototype.

## What is ready

| Part | State |
|---|---|
| Backend and HTTP API | Ready to bind. Every operation in [api.md](api.md) answers from real modules, and tests call each of them over HTTP. The [acceptance matrix](acceptance.md) says what was observed with real models and what was not |
| Typed client and hooks, `web/src/api` | Ready. The harness and its browser test use them |
| Harness, `/harness` | Ready as a tool. It is no product interface |
| Product screens, `web/src/features` | None exists. The folder is empty, `/` shows only the name, and so no screen uses the API yet |

## Start

| Mode | Server | Web |
|---|---|---|
| Fixture | `bun run dev:fixtures` | `bun run dev:web` |
| Live | `docker compose up --build --wait`, or `bun run start` | `bun run dev:web`, or the built client on `http://127.0.0.1:3000` |
| Replay | A server that was started as a replay | `bun run dev:web` |

A live server with a key calls a paid model on its own. `BACKGROUND_WORK=reduced` or `off` limits that, see [what costs money](paid-work.md). The two other modes cost nothing.

Every server listens on port 3000, so switching the mode means switching the server. For one that runs elsewhere, name it: `VITE_API_TARGET=http://127.0.0.1:3190 bun run dev:web`.

The server says which mode it is in, and nothing in the client chooses one. Put `<ModeBanner />` from `@/components/mode-banner` above everything else. It shows a fixture, a replay and any note of the server, and nothing in an ordinary live run.

**Fixtures.** Everything is invented and gone when the server stops. Read state, comments, resolutions and pins work. Writes to data sources answer with their example and change nothing. `ticket-1` is open and a priority, `ticket-2` is open without a Topic, and `ticket-3` is resolved and its answer was used later. The conclusion chooses the outcome: with `#fail` the processing fails until somebody retries, with `#empty` it holds no assertion, and any other one is admitted after four seconds.

## Hooks

```tsx
const ticket = useApiQuery("getTicket", { params: { ticketId } })
const beliefs = usePagedApiQuery("listBeliefs", { query: { state: "active", kind } }, { keepPrevious: true })
const comment = useApiMutation("addComment")
comment.mutate({ params: { ticketId }, body: { text, mentions: ["robin"], references: [ref] } })
const { member, members, groups, nameOf, select } = useViewer()
```

- The name of an operation is the only thing to look up. Input and answer are typed from the contract, and every answer is checked against it. Pass values as they are: `unread: true`, `beliefKey: { belief_id, revision }`.
- A read is repeated every `pollSeconds`, on focus and after every write. Do not add timers or invalidations.
- `usePagedApiQuery` returns `items` with each record once, `first` for `total` and `counts`, `hasNextPage` and `fetchNextPage`.
- A write is never repeated by itself, and nothing is shown before the server confirmed it. It stays `isPending` until the screen is fresh again.
- An error is an `ApiRequestError` with `code`, `retryable` and a message that can be shown. Beside the codes of the API there are `network` (nobody answered) and `contract` (the answer has another shape). Check with `hasCode(error, "conflict")`.
- After a `conflict` the hooks fetch everything again. The screen only shows the message. A composer disappears because `canComment` is then false.
- `select(id)` changes the viewer. It is stored in the browser and sent as `X-Member-Id`. Read state, pins and counts of the previous viewer do not leak, because the member is part of every query key. Two tabs can show two viewers until they reload.
- Outside React, `api.getTicket({ params: { ticketId } })` from `@/api/client` does the same request.

`/harness` shows every operation on plain HTML. It is a tool and not the product. Copy from [web/src/harness](../web/src/harness/index.tsx): the Ticket with its composer is in `ticket.tsx`, filters in `findings.tsx`, the analysis in `analysis.tsx`, upload and preview in `intake.tsx`.

`bun run test:web` drives the harness with two viewers in Chromium, on fixtures that it starts itself. `bun run test:web --url http://127.0.0.1:3000` does it on a running server. It restores the read state and pins that it changes. Comment and resolution run there only with `--close <ticket-id>`, because they close that Ticket for good, and the last check waits for a real model to read the conclusion. It needs Playwright with Chromium on the machine.

## Screens of the prototype

| Screen | Operations | Fields and notes |
|---|---|---|
| Sidebar, account | `getSession`, `listMembers`, `countFindings`, `listTopics` | Badge: `unread` of `countFindings` with `delivery: "notify"`. Pins: `listTopics` with `pinned: true`. The account menu becomes the member switch. |
| Inbox (提醒) | `listFindings` with `delivery: "notify"` | `question` is the title. `isRead`, `topics[]` (can be empty), `commentCount`, `publishedAt`. |
| All findings (全部发现) | `listFindings`, `countFindings` | Same filters for both: `delivery`, `classification`, `status`, `unread`, `topic`, `untagged`, `participant`, `from`, `to`, `text`. `sort` is `newest` or `oldest`. |
| Finding, evidence (参考依据) | `getTicket` | `cited[]`: `belief.kind`, `belief.claim`, `sources[].location` with `sources[].ref.locator`, `isActive`. `reason` is the paragraph below the question. |
| Mark as read | `markFindings` | Opening a finding marks nothing. Send it when the screen opens one. Takes up to 200 IDs. |
| Finding, discussion (动态) | `getTicket`, `addComment` | `discussion[]` has no IDs. Turns are only added at the end, so the index is a stable key. Mention picker: `members`. Citation picker: `listBeliefs` with `text`. |
| Finding, timeline | `getTicket`, `getTicketTrace` | Asked: `judgment`. Review: `trace.review`. Resolved: `resolution`. Reused: `trace.reuse[]` with `headline` and `assessment`. |
| Confirm the conclusion (确认并提交反馈) | `resolveTicket`, `retryResolution` | `resolution.processing.state`, `beliefs[]` with their claims, `canRetry`, `lastFailure`. |
| Analysis drawer (分析过程) | `getJudgment` | See [below](#analysis-drawer). |
| Source drawer (原始证据) | `getSourceFragment`, `getSource` | `lines[]` with `number`, `text`, `isCited`. A citation of a whole source has no `locator`, and then no line is marked. `source.origin`, `captured_at`, `content_hash`, `coverage`. Other uses: `citedBy[]`. |
| Knowledge (团队认知库) | `listBeliefs` | `counts` for the tabs. Archive: `state: "retired"`. Origin: `origins[]`, empty for an inference. |
| Belief | `getBelief` | `revisions[]` with `origin`, `replacedBy`, `replaces[]`, `premises[]`, `sources[]`, `citedBy[]`, `findings[]`. |
| All Topics (全部主题) | `listTopics`, `pinTopic` | `findings`, `beliefs.active`, `beliefs.retired`, `unreadPriority`, `isPinned`. |
| Activity (核查动态) | `listActivity`, `listJudgments` | 核查记录 `investigation`, 数据同步 `intake`, 约定沉淀 `feedback`, 自动整理 `maintenance`, and `publication`. `counts` ignore the filter. `judgmentId`, `ticketIds`, `beliefs` and `intake` are the links. |
| Search (⌘K) | `search` | Four lists with totals. The jumps to pages belong to the client. |
| Data sources, GitHub PR | `listRepositories`, `getRepository`, `addRepository`, `setRepository`, `checkRepository`, `syncRepository`, `backfillRepository`, `listPullRequests`, `getPullRequest`, `retryPullRequest` | `access.status` is what GitHub allows and `enabled` what a person chose. Show progress from `isSyncing`, `backfill` and `pullRequests`. |
| Data sources, documents | `getIntakeCapabilities`, `listDocuments`, `previewDocument`, `addDocument`, `addDocumentVersion`, `getDocumentVersion`, `setDocument`, `retryDocumentVersion` | Compare the file size with `documents.maxBytes` before an upload. `base64Of(file)` from `@/api/document-file` gives the body. |

### Analysis drawer

| Prototype | Field of `getJudgment` |
|---|---|
| 触发来源 | `results[].seed` and `results[].belief` |
| 关联结论 | `results[].outputs[]`, `inferred` or `review`. `results[].assessment` is `aligned` only if that was recorded with evidence. |
| 采用的依据 | `runs[].evidence[]` with `stage: "adopted"` |
| 已参考但未采用 | `stage: "opened"` |
| 未展开的候选记录 | `stage: "hit"` |
| 异常提示 | `runs[].failure`, `searches[].contributions[].status` and `.limitations` |
| 索引同步水位 | `runs[].projections[]`: `checkpoint` and `status` |
| 模型调用用量 | `runs[].usage[]` by `model` and `purpose` |

Claims and file names of all references stand once in `beliefs[]` and `sources[]` of the same answer. `seeds: "unknown"` means that nothing recorded says for which Seed a record was read. Tokens are `known` plus `unknownCalls`: show both and never a sum that hides the unknown part.

## What the prototype shows and the API does not have

| Prototype | Instead | Why |
|---|---|---|
| Short title of a finding | `question` | The system records no other words. |
| 直接冲突, 依据不足 and any severity | `classification`: difference or open question | There are two classes. Priority is `delivery` and says nothing about the class. |
| 未核查范围 as a field | `reason` | Limits stand there only if the role wrote them down. |
| Reason for each hit in an analysis | The stage alone | None is recorded. Do not write one. |
| Fixed stages such as 检索规划 | `usage[].purpose` | A run has no fixed stages. |
| "14/14" of an index | `checkpoint`, `status` | The goal of the wait is not part of the answer. |
| Workspace switch, sign-out | Leave them out | `features` says false. The members are presets without accounts. |
| E-mail address of a member | `title` and groups | None is configured. |
| Topic of a Belief, 查看同主题认知 | The Topics of its `findings[]` | Topics belong to findings. |
| Topics with zero findings | An empty state | Only active Topics exist. One becomes active with the second published finding. |
| 待核实 on an inference | `kind` and `confidence` | No Belief waits for a confirmation. |
| Notification sent, monitoring after publication | Leave them out | No such event is recorded. |
| Install the GitHub App, manage permissions | `access.status`, `hasToken` | The server holds a token or none. |
| Other branches, open, draft or bot PRs, path filters | Leave them out | Merged pull requests into the main branch only. |
| 最近 20 个 PR | `backfillRepository` with `since` | A backfill starts at a date. |
| Word upload, images, headings as locators | `documents.formats`, `omissions[]`, `L12-L18` | UTF-8 Markdown and plain text. A locator names lines. |
| Remove a document | Leave it out | Admitted evidence stays. |
| 存在冲突 on a document | `admitted.linkedFindings[]` with `isResolved` | A link does not say that there is a conflict now. |
| Number of words and sections, 版本说明, who uploaded | `lines`, `bytes`, `beliefCount`, `addedAt` | Not recorded. |

## The twelve adjustments of #37

| | Where it shows |
|---|---|
| R1 | `getSession.features` is false for the switch and sign-out. `listMembers.groups` only label people. |
| R2 | `classification` and `delivery` are two independent fields and filters. |
| R3 | `canComment` false replaces the composer by `resolution`: `resolver`, `resolvedAt`, `conclusion`, `processing`. No operation reopens a Ticket. |
| R4 | `cited[]` holds one entry for each side, with `sources[]` down to the lines. |
| R5 | `trace.review` and `trace.reuse[]` are the only later events, each with its time. |
| R6 | `runs[].evidence[]` has a stage and no reason. `seeds` can be `unknown`. |
| R7 | `runs[].projections`, `searches` and `usage` as recorded, by model and purpose. |
| R8 | `getBelief`: `revisions[]`, `isCurrent`, `belief.retirement_reason`, `replacedBy`, `replaces[]`. |
| R9 | `topics: []`, the filter `untagged`, and an empty `listTopics`. |
| R10 | `getIntakeCapabilities.github` says what is supported. `mergedAt` is the merge and no deployment. |
| R11 | `getIntakeCapabilities.documents`, `linkedFindings[]`. There is no operation that deletes. |
| R12 | `addDocument.guidance` is false unless set, `setDocument` changes it, and `maintenance` is apart from `processing`. |

## The groups A01–A25 of #37

The issue describes them in four groups and gives no text for a single number. A14 does not occur there. This table keeps the groups.

| Group | Operations |
|---|---|
| A01–04, A21: directory, preferences, people filter, feed, batch read state, comment counts, closed Tickets | `getSession`, `listMembers`, `listFindings` (`participant`, `sort`, paging, `commentCount`), `countFindings`, `markFindings`, `getTicket` (`resolution`, `processing`). The only stored preferences are pins and the member in the browser. |
| A05–10, A15–16: Belief history, source identity, evidence of both sides, alignment, reuse | `listBeliefs`, `getBelief`, `getSource`, `getSourceFragment`, `getJudgment` (`assessment`), `getTicketTrace` (`nodes`, `reuse`) |
| A11–12, A17–20: repositories, sync, backfill, documents, guidance | All operations under `/api/integrations` and `/api/documents`. The check of older Beliefs is only visible as `maintenance` and in `listActivity`. |
| A13, A22–25: Topics, pins, counts | `listTopics`, `getTopic`, `pinTopic`, `listFindings` with `topic` or `untagged` |
