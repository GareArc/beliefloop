# Binding the screens to the API

For the team that builds the product screens. The API and its generated contract are the boundary. [api.md](api.md) lists every operation with an example. A frontend outside of this repository uses the [generated TypeScript types](../openapi/README.md) or `GET /api/openapi.json`. Inside of it, `web/src/api` has a typed client and hooks, so a screen needs no route, no schema and no `fetch`. [Issue #37](https://github.com/GareArc/beliefloop/issues/37) holds the review of the prototype.

## Operation readiness

Target for [API readiness](https://github.com/GareArc/beliefloop/issues/92). Until generated contracts expose these fields, use the shipped operations below. The prototype in #37 is a design reference. Record its reviewed version and unmapped interactions before claiming screen coverage.

Use one generated OpenAPI document. Each operation declares `x-implementation-status` as `implemented` or `planned`. Fixture mode is an independent session mode. A planned operation includes the future success schema and examples and the current live error. Generate TypeScript and documentation from the same executable contract. Preserve existing operation IDs and successful behavior.

| Signal | Client behavior |
|---|---|
| Planned, valid authorized request in live mode | Show feature pending. HTTP 501 with `{"error":{"code":"not_implemented","message":"Feature pending","retryable":false}}`. No work scheduled or domain writes |
| Fixture mode | Label examples. Exercise success, empty, error and partial results with stable synthetic references and no live dependencies |
| Implemented but not configured | Show the missing prerequisite and a permitted setup action. Never treat missing credentials as planned |
| No session or insufficient permission | Follow sign-in or hide privileged actions. The server still enforces access |
| Temporary outage or conflict | Use the declared error and retry policy. Refresh stale state before another write |

Expose effective capability information for the current user (supported, configured, permitted, operational state and safe reason). Reuse session and integration reads where sufficient. A frontend visibility check cannot authorize a request. Only explicitly scoped bootstrap and sign-in exchanges may bypass normal session admission for setup.

For each user action record the owning domain, role, method/path, operation ID, success, errors, fixture, implementation status and test in the [handoff matrix](https://github.com/GareArc/beliefloop/issues/92). Include filtering, pagination, sort stability and time boundaries when relevant. Verify schema parity, unauthorized denial, invalid input and authorized planned responses with a generated consumer.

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

With the fixture server and a replay the members are simulated and nobody signs in at Google. A live server needs the [sign-in settings](deployment.md#2-settings), with `PUBLIC_BASE_URL` as the address of the page: `http://localhost:5173` for the dev server, which passes `/api` on. See [for the frontend](deployment.md#10-for-the-frontend).

Every server listens on port 3000, so switching the mode means switching the server. For one that runs elsewhere, name it: `VITE_API_TARGET=http://127.0.0.1:3190 bun run dev:web`.

The server says which mode it is in, and nothing in the client chooses one. Put `<ModeBanner />` from `@/components/mode-banner` above everything else. It shows a fixture, a replay and any note of the server, and nothing in an ordinary live run.

**Fixtures.** Everything is invented and gone when the server stops. Read state, comments, resolutions and pins work. Repositories show every state, and enabling, archiving, restoring and adding one work. Sync, backfill, access check and a new document answer with an example and change nothing. `ticket-1` is open and a priority, `ticket-2` is open without a Topic, and `ticket-3` is resolved and its answer was used later. The conclusion chooses the outcome: with `#fail` the processing fails until somebody retries, with `#empty` it holds no assertion, and any other one is admitted after four seconds.

## Sign-in, roles and errors

| Situation | What to do |
|---|---|
| `getSession` answers 401 `unauthenticated` | Show the sign-in. It is a navigation and no `fetch`: `location.href = "/api/auth/google/login?returnTo=" + encodeURIComponent(path)`. The browser comes back to `returnTo` with a session cookie |
| `?signInError=<code>` in the address | The sign-in did not work: `cancelled`, `expired`, `domain_not_allowed`, `email_not_verified`, `account_disabled` or `failed`. Nobody has a session then |
| 401 from any other operation | The session ended or the account was disabled. Drop what is cached and show the sign-in |
| Signing out | `POST /api/auth/logout` with `Content-Type: application/json` and `{}`. It answers 204. Load the page again afterwards |
| A control for an Admin | Show it if its permission stands in `getSession.permissions`: `manage_workspace`, `manage_sources`, `manage_members`. Everybody has `participate`. Operations for an Admin are marked in the contract and answer 403 `forbidden` to others |
| `getSession.setupCompletedAt` is null | The shared setup is open. An Admin sees the steps of `getSetup`. Others can use everything meanwhile |
| `getSession.onboardedAt` is null | The first visit of this person. Show the welcome, then send `acknowledgeOnboarding`. It is independent of the setup |

- The browser sends the cookie on its own on the same origin. No script can read it, and there is no token, no CSRF header and no `Authorization` header to send. Requests from another origin do not work: there is no CORS.
- Every error has the body `{ "error": { "code", "message", "retryable" } }`. The contract lists the exact statuses of each operation. Only the sign-in steps answer with a redirect or without a body.
- `X-Member-Id` selects a simulated member on the fixture server and in a replay. It is no part of the contract, and a live server ignores it.

- Every operation can answer 503 `unavailable`. If all of them do, `getSession` included, the server has no complete sign-in configuration. Show the message: only an operator can correct it, at `/readyz` and in the log. Nobody is signed out by it, so do not send people to the sign-in.

**Changed since the first contract.** 401 and 403 exist, and all operations need a session. `getSession` has `authentication`, `permissions`, `expiresAt`, `setupCompletedAt`, `onboardedAt` and `features.signOut`. A repository, pull request and version have `status` and `allowedActions`, and a repository can be archived. A member has `email`, `avatarUrl`, `role` and `isActive`, and `title` can be null. `listMembers` has `historical`: people whom earlier records name and who have no account. They can be shown and filtered by, and not mentioned.

**New state `degraded`.** A `status.state` has one more value. It means that everything goes on and single inputs failed. `failed` is left for something that does not work as a whole.

- *Repository:* the reason `pull_requests_failed` is now `degraded` and was `failed`. `pullRequests.failed` says how many, `listPullRequests` with `state: "failed"` which ones. Each of them has the state `failed` of its own, its `processing.failure`, and `retry` in `allowedActions` for an Admin. The state goes away with the last failure.
- *`getStatus`:* the reason `some_failed` of `documents`, `pullRequests` and `conclusions` is `degraded` as well.
- *Repository as a whole:* `sync_failed` stays `failed`, and `access_refused`, `rate_limited`, `disabled` and `archived` keep their states. They come before `pull_requests_failed`, so read `pullRequests.failed` if you want to show both.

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
- `isSignedOut` of `useViewer` and `signInUrl`, `signOut` from `@/api/client` are the sign-in.
- `select(id)` changes a simulated member and has no effect on a live server. Read state, pins and counts of the previous viewer do not leak, because the member is part of every query key. Two tabs can show two viewers until they reload.
- Outside React, `api.getTicket({ params: { ticketId } })` from `@/api/client` does the same request.

`/harness` shows every operation on plain HTML. It is a tool and not the product. Copy from [web/src/harness](../web/src/harness/index.tsx): the Ticket with its composer is in `ticket.tsx`, filters in `findings.tsx`, the analysis in `analysis.tsx`, upload and preview in `intake.tsx`.

`bun run test:web` drives the harness with two viewers in Chromium, on fixtures that it starts itself. `bun run test:web --url http://127.0.0.1:3000` does it on a running server. One with a real sign-in needs the cookie values of two sessions, the first of an Admin: `--session <value> --session <value>`. It restores the read state and pins that it changes. Comment and resolution run there only with `--close <ticket-id>`, because they close that Ticket for good, and the last check waits for a real model to read the conclusion. It needs Playwright with Chromium on the machine.

## Setup of the workspace

`completeSetup` records that an Admin finished the setup. It is no judgment about the knowledge, so do not call the workspace ready, complete or verified because of it.

- **Recommend guidance first, and let people skip it.** A document with the team's rules is what later findings are compared with. `steps.guidance.state` is `open` while none is marked as guidance. `needs` then offers `addDocument`, and also `setDocument` if a document is there that could be marked. `documents` and `guidanceDocuments` count both.
- **Skipping needs no request.** The step stays in `outstanding`, also after the completion, so you can offer it later in the same way. Documents can be added at any time.
- **What the button needs** is one of these: a document, a repository that GitHub lets the server read, or a Belief from before. `completionBlock` is `no_input` without any of them. It never waits for the model, an investigation or a finding.
- **The personal welcome is separate.** A new member finds the setup done and gets only the own welcome. Nothing that a member does resets the setup.

## Screens of the prototype

| Screen | Operations | Fields and notes |
|---|---|---|
| Sidebar, account | `getSession`, `listMembers`, `countFindings`, `listTopics` | Badge: `unread` of `countFindings` with `delivery: "notify"`. Pins: `listTopics` with `pinned: true`. The account menu shows `member` and signs out. |
| Setup of the workspace | `getSetup`, `completeSetup` | `steps` with `state` and `needs`: what helps, who can do it and which operation does it. `canComplete` and `completionBlock` for the button. One input is enough, no step has to be done. See [below](#setup-of-the-workspace). |
| Personal welcome | `getOnboarding`, `acknowledgeOnboarding`, `updateProfile` | `isFirstVisit`, `missingProfileFields`. |
| Members | `listMembers`, `updateMember` | `role`, `isActive`. For Admins. |
| Status, empty Inbox | `getStatus` | Each part has `state`, `reason` and `action`. Translate the codes, and poll after its own `pollSeconds`. Neither an empty Inbox nor an idle investigation means that everything agrees. `review` is `withheld`: whether a question waits for its review is private. |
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
| Data sources, GitHub PR | `listRepositories`, `getRepository`, `addRepository`, `setRepository`, `checkRepository`, `syncRepository`, `backfillRepository`, `archiveRepository`, `restoreRepository`, `listPullRequests`, `getPullRequest`, `retryPullRequest` | Show `status`: one `state`, its `reason` and `until`. Do not derive it from the other fields. `allowedActions` names the buttons for this person now, and is empty for a Member. Archived ones only come with `archived: true`. There is no rename: another repository is another subscription. |
| Data sources, documents | `getIntakeCapabilities`, `listDocuments`, `previewDocument`, `addDocument`, `addDocumentVersion`, `getDocumentVersion`, `setDocument`, `retryDocumentVersion` | `status` and `allowedActions` as above, and the state of a document is that of `versions[0]`. Compare the file size with `documents.maxBytes` before an upload. `base64Of(file)` from `@/api/document-file` gives the body. |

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
| Workspace switch | Leave it out | `features` says false. There is one Workspace. |
| Groups of a member | `title` | Nothing assigns an account to a group yet, so `groupIds` is empty. |
| Topic of a Belief, 查看同主题认知 | The Topics of its `findings[]` | Topics belong to findings. |
| Topics with zero findings | An empty state | Only active Topics exist. One becomes active with the second published finding. |
| 待核实 on an inference | `kind` and `confidence` | No Belief waits for a confirmation. |
| Notification sent, monitoring after publication | Leave them out | No such event is recorded. |
| Install the GitHub App, manage permissions | `access.status`, `hasToken` | The server holds a token or none. |
| Other branches, open, draft or bot PRs, path filters | Leave them out | Merged pull requests into the main branch only. |
| 最近 20 个 PR | `backfillRepository` with `since` | A backfill starts at a date. |
| Word upload, images, headings as locators | `documents.formats`, `omissions[]`, `L12-L18` | UTF-8 Markdown and plain text. A locator names lines. |
| Remove a document or a repository | Archive the repository. A document has no such action | Admitted evidence stays. |
| 存在冲突 on a document | `admitted.linkedFindings[]` with `isResolved` | A link does not say that there is a conflict now. |
| Number of words and sections, 版本说明, who uploaded | `lines`, `bytes`, `beliefCount`, `addedAt` | Not recorded. |

## The twelve adjustments of #37

| | Where it shows |
|---|---|
| R1 | `getSession.features` is false for the switch. `listMembers.groups` only label people. |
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
| A01–04, A21: directory, preferences, people filter, feed, batch read state, comment counts, closed Tickets | `getSession`, `listMembers`, `listFindings` (`participant`, `sort`, paging, `commentCount`), `countFindings`, `markFindings`, `getTicket` (`resolution`, `processing`). The only stored preferences are pins and the own profile. |
| A05–10, A15–16: Belief history, source identity, evidence of both sides, alignment, reuse | `listBeliefs`, `getBelief`, `getSource`, `getSourceFragment`, `getJudgment` (`assessment`), `getTicketTrace` (`nodes`, `reuse`) |
| A11–12, A17–20: repositories, sync, backfill, documents, guidance | All operations under `/api/integrations` and `/api/documents`. The check of older Beliefs is only visible as `maintenance` and in `listActivity`. |
| A13, A22–25: Topics, pins, counts | `listTopics`, `getTopic`, `pinTopic`, `listFindings` with `topic` or `untagged` |
