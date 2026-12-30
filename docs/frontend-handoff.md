# Binding the screens to the API

For the team that builds the product screens. The API and its generated contract are the boundary. [api.md](api.md) lists every operation with an example. A frontend outside of this repository uses the [generated TypeScript SDK](../openapi/README.md) or `GET /api/openapi.json`. Inside of it, `web/src/api` has a typed client and hooks, so a screen needs no route, no schema and no `fetch`. They send each request with the same SDK and check each answer against the contract, which the SDK does not. So a screen never imports the SDK itself. [Issue #37](https://github.com/GareArc/beliefloop/issues/37) holds the review of the prototype.

## Operation readiness

Every operation is built at the moment. A later one can be planned: its route, access, validation and answers are fixed, and the logic behind it is missing. `x-implementation-status` in the [OpenAPI document](../openapi/README.md) and the column *Status* in [api.md](api.md) say which. A fixture server answers both kinds in the same way, so build the screen against it now.

| Signal | Client behavior |
|---|---|
| Planned operation on a live server | Show "feature pending". HTTP 501 with `{"error":{"code":"not_implemented","message":"Feature pending","retryable":false}}`. No work scheduled or domain writes |
| `X-Execution-Mode: fixture` on every answer | Label examples. Exercise success, empty, error and partial results with stable synthetic references and no live dependencies |
| Implemented but not configured | Show the missing prerequisite and a permitted setup action. Never treat missing credentials as planned |
| No session or insufficient permission | Follow sign-in or hide privileged actions. The server still enforces access |
| Temporary outage or conflict | Use the declared error and retry policy. Refresh stale state before another write |

**What to offer.** `getCapabilities` tells the viewer for each feature:

| Field | Means |
|---|---|
| `supported` | `all`, `some` or `none` of its operations are built. `plannedOperations` names the others |
| `permitted` | Which part of it this person may use: `all`, `some` or `none` |
| `configured` | `false`: something has to be set up first. `null`: it needs nothing |
| `state`, `reason`, `action` | The codes of `getStatus`, with the next step if this person can take it |

Use it for navigation and empty states. It decides nothing: the server checks every request. The coverage matrix in [#92](https://github.com/GareArc/beliefloop/issues/92) maps each action of a person to its operation, permission, status, fixture and test.

## What is ready

| Part | State |
|---|---|
| Backend and HTTP API | Ready to bind. Operations that are marked as implemented in [api.md](api.md) answer from real modules, and tests call each of them over HTTP. The [acceptance matrix](acceptance.md) says what was observed with real models and what was not |
| Typed client and hooks, `web/src/api` | Ready. The harness and its browser test use them |
| Harness, `/harness` | Ready as a tool. It is no product interface |
| Product screens, `web/src/features` | Inbox, All findings, Knowledge with its graph, Topics, Search, Activity, Data sources, Members, Models and Workspace setup use the API. The first setup, the other settings, the assistant, notifications, analytics, groups and the audit log have no screen |

## Start

| Mode | Server | Web |
|---|---|---|
| Fixture | `bun run dev:fixtures` in `backend/` | `pnpm dev` in `web/` |
| Live | `docker compose up --build --wait`, or `bun run start` in `backend/` | `pnpm dev`, or the built client on `http://127.0.0.1:3000` |
| Replay | A server that was started as a replay | `pnpm dev` |

A live server with a key calls a paid model on its own. `BACKGROUND_WORK=reduced` or `off` limits that, see [what costs money](paid-work.md). The two other modes cost nothing.

With the fixture server and a replay the members are simulated and nobody signs in at Google. A live server needs the [sign-in settings](deployment.md#2-settings), with `PUBLIC_BASE_URL` as the address of the page: `http://localhost:5173` for the dev server, which passes `/api` on. See [for the frontend](deployment.md#10-for-the-frontend).

Every server listens on port 3000, so switching the mode means switching the server. For one that runs elsewhere, name it: `VITE_API_TARGET=http://127.0.0.1:3190 pnpm dev`. With a server elsewhere you need Node and pnpm alone, see [development](development.md#frontend).

The server says which mode it is in, and nothing in the client chooses one. Put `<ModeBanner />` from `@/components/mode-banner` above everything else. It shows a fixture, a replay and any note of the server, and nothing in an ordinary live run.

`bun run dev:fixtures --setup` starts as a new installation, to build the [first setup](#first-setup-of-an-installation). The generated SDK is [tested](../backend/tests/sdk/client.test.ts) with that server.

**Fixtures.** Everything is invented and gone when the server stops. Read state, comments, resolutions and pins work. Repositories show every state, and enabling, archiving, restoring and adding one work. A pull request imported by its address waits in the list. Sync, backfill, access check and a new document answer with an example and change nothing. `ticket-1` is open and a priority, `ticket-2` is open without a Topic, and `ticket-3` is resolved and its answer was used later. The conclusion chooses the outcome: with `#fail` the processing fails until somebody retries, with `#empty` it holds no assertion, and any other one is admitted after four seconds. A question to the assistant with `#fail` breaks off, and one with `#empty` finds nothing.

## Sign-in, roles and errors

| Situation | What to do |
|---|---|
| Start of the page | Ask `getSetupStatus`, which needs no session. `initialized: false` leads to the [first setup](#first-setup-of-an-installation) |
| `getSession` answers 401 `unauthenticated` | Show the sign-in. It is a navigation and no `fetch`: `location.href = "/api/auth/google/login?returnTo=" + encodeURIComponent(path)`. The browser comes back to `returnTo` with a session cookie |
| `?signInError=<code>` in the address | The sign-in did not work: `cancelled`, `expired`, `domain_not_allowed`, `email_not_verified`, `account_disabled`, `wrong_account`, `settings_changed`, `setup_required` or `failed`. An earlier session stays |
| 401 from any other operation | The session ended or the account was disabled. Drop what is cached and show the sign-in |
| Signing out | `POST /api/auth/logout` with `Content-Type: application/json` and `{}`. It answers 204. Load the page again afterwards |
| A control for an Admin | Show it if its permission stands in `getSession.permissions`: they begin with `manage_`. Everybody has `participate`. Operations for an Admin are marked in the contract and answer 403 `forbidden` to others |
| `getSession.setupCompletedAt` is null | The shared setup is open. An Admin sees the steps of `getSetup`. Others can use everything meanwhile |
| `getSession.onboardedAt` is null | The first visit of this person. Show the welcome, then send `acknowledgeOnboarding`. It is independent of the setup |

- The browser sends the cookie on its own on the same origin. No script can read it, and there is no token, no CSRF header and no `Authorization` header to send. Requests from another origin do not work: there is no CORS.
- Every error has the body `{ "error": { "code", "message", "retryable" } }`. The contract lists the exact statuses of each operation. Only the sign-in steps answer with a redirect or without a body.
- `X-Member-Id` selects a simulated member on the fixture server and in a replay. It is no part of the contract, and a live server ignores it.

- Every operation can answer 503 `unavailable`. If all of them do, `getSession` included, the server has no complete sign-in configuration. Show the message: only an operator can correct it, at `/readyz` and in the log. Nobody is signed out by it, so do not send people to the sign-in.

`listMembers.historical` holds people whom records name and who have no account. They can be shown and filtered by, and not mentioned.

**The state `degraded`.** Everything goes on, and single inputs failed. `failed` is for something that does not work as a whole.

- *Repository:* the reason `pull_requests_failed` is `degraded`. `pullRequests.failed` says how many, `listPullRequests` with `state: "failed"` which ones. Each of them has the state `failed` of its own, its `processing.failure`, and `retry` in `allowedActions` for an Admin. The state goes away with the last failure.
- *`getStatus`:* the reason `some_failed` of `documents`, `pullRequests` and `conclusions` is `degraded` as well.
- *Repository as a whole:* `sync_failed` is `failed`. `access_refused`, `rate_limited`, `disabled` and `archived` have states of their own. They come before `pull_requests_failed`, so read `pullRequests.failed` if you want to show both.

## Hooks

```tsx
const ticket = useApiQuery("getTicket", { params: { ticketId } })
const beliefs = usePagedApiQuery("listBeliefs", { query: { state: "active", kind } }, { keepPrevious: true })
const comment = useApiMutation("addComment")
comment.mutate({ params: { ticketId }, body: { text, mentions: ["robin"], references: [ref] } })
const { member, members, groups, nameOf, select } = useViewer()
```

- The name of an operation is the only thing to look up. Input and answer are typed from the contract, and every answer is checked against it. Pass values as they are: `unread: true`, `beliefId: { belief_id }`.
- A read is repeated every `pollSeconds`, on focus and after every write. Do not add timers or invalidations.
- `usePagedApiQuery` returns `items` with each record once, `first` for `total` and `counts`, `hasNextPage` and `fetchNextPage`.
- A write is never repeated by itself, and nothing is shown before the server confirmed it. It stays `isPending` until the screen is fresh again.
- An error is an `ApiRequestError` with `code`, `retryable` and a message that can be shown. Beside the codes of the API there are `network` (nobody answered) and `contract` (the answer has another shape). Check with `hasCode(error, "conflict")`.
- After a `conflict` the hooks fetch everything again. The screen only shows the message. A composer disappears because `canComment` is then false.
- `isSignedOut` of `useViewer` and `signInUrl`, `signOut` from `@/api/client` are the sign-in.
- `select(id)` changes a simulated member and has no effect on a live server. Read state, pins and counts of the previous viewer do not leak, because the member is part of every query key. Two tabs can show two viewers until they reload.
- Outside React, `api.getTicket({ params: { ticketId } })` from `@/api/client` does the same request.

`/harness` shows every operation on plain HTML. It is a tool and not the product. Copy from [web/src/harness](../web/src/harness/index.tsx): the Ticket with its composer is in `ticket.tsx`, filters in `findings.tsx`, the analysis in `analysis.tsx`, upload and preview in `intake.tsx`.

`bun tests/browser/run.ts` drives the harness with two viewers in Chromium, on fixtures that it starts itself. `bun tests/browser/run.ts --url http://127.0.0.1:3000` does it on a running server. One with a real sign-in needs the cookie values of two sessions, the first of an Admin: `--session <value> --session <value>`. It restores the read state and pins that it changes. Comment and resolution run there only with `--close <ticket-id>`, because they close that Ticket for good, and the last check waits for a real model to read the conclusion. It needs Playwright with Chromium on the machine.

## Beliefs, time and Tickets

A Belief has one permanent ID and content that never changes. It is `active` or `retired`, and the one change is its retirement, once and for good. So a reference is `{ belief_id }` and nothing else. The [glossary](../CONTEXT.md#cognition) has the terms.

| Question | Where it stands |
|---|---|
| Which Belief | `ref` or `belief.id`. The path parameter `beliefId` of `getBelief`, `getBeliefGraph`, `getBeliefReplacements` and `getBeliefImpact` is this ID as text. The hooks take the reference: `params: { beliefId: ref }`. `displayId` is a label and opens nothing |
| A Belief in a list | `BeliefSummary`, as it is now. `createdAt` never changes. `retiredAt` is null while it is Active |
| One Belief | `BeliefDetail`: `belief`, `created` and `retired` with operation, actor, time and `ticketId`, `replacedBy`, `replaces[]`, `premises[]`, `sources[]`, `citedBy[]`, `findings[]`. The reason of the retirement is `belief.retirement.reason`. `created` or `retired` can be null because the operation cannot be found, so take the state from `belief.state` |
| What a run saw | `observed` with `state` and `at`, from the recorded read. It stands in `getJudgment` at `beliefs[]` and `runs[].evidence[]`, and in `getTicketTrace` at `nodes[]`. `null` means that no recorded read opened the Belief there. Then say that it is unknown, and do not show the present state in its place |
| What is true now | `belief.state` beside `observed`. Show both, with their times, if they differ |
| Evidence of a finding | `cited[]` of `getTicket`: `belief` as it is now and `isActive`. A target or a premise was Active when the Ticket was published |
| Links in the explorer | `rests_on`, `cites`, `asks_about`, `adopts`, `asked_by`, `answered_in`. A retirement is no edge: `belief.state` of the node marks it, and `getBeliefReplacements` leads to the replacement. The key of a node is `belief:<belief_id>` |
| Which finding | `finding.id` is the ID of the Ticket and the `ticketId` of every operation, also in `ticketIds[]`, origins and outputs. `displayId` is a label. An analysis can have no, one or several Tickets |

### Breaking changes

The present contract is not compatible with a client that was generated before Beliefs had one permanent identity. Generate the types again and adapt:

| Before | Now |
|---|---|
| `BeliefRef` `{ belief_id, revision }` | `{ belief_id }`, in answers, bodies and `references[]` |
| `/api/beliefs/:beliefKey` with `<belief_id>@<revision>`, also in `/graph`, `/replacements` and `/impact` | `/api/beliefs/:beliefId` with the ID alone. Stored links with `@<revision>` lead nowhere |
| `belief.revision`, `recorded_at`, `retirement_reason`, `replaced_by` | `belief.created_at`, `created_watermark`, and `belief.retirement` with `at`, `watermark`, `reason`, `replaced_by` |
| `BeliefSummary.recordedAt` | `createdAt` and `retiredAt` |
| `BeliefDetail.revisions[]`, `isCurrent`, `head` | `created`, `retired`, `belief.state` |
| `CitedBeliefView.current` and `belief` as it was cited | `belief` as it is now, and `isActive` |
| No information on what a run saw | `observed` in the analysis and the trace |
| Explorer edge `follows`, node key `belief:<belief_id>@<revision>` | No such edge. Node key `belief:<belief_id>` |

## First setup of an installation

A page without a session, at `/setup`, where `beliefloop setup` sends the operator. All steps belong to one browser, because a cookie holds the claim.

1. `getSetupStatus`. Show `callbackUrl`: it has to be registered at Google.
2. `redeemSetupCode` with the code of the operator.
3. `saveSetupSignIn` with the client, the domain and the address of the first Admin. `getSetupSignIn` gives back what is staged, without the secret, after a reload.
4. `testSetupSignIn` says whether Google accepts the client. It cannot check the callback.
5. Navigate to `/api/auth/setup/google?returnTo=…`. The person comes back as an Admin with a session, or with `signInError`, and then nothing changed.

The same page serves `beliefloop setup --recover`. `getSetupStatus` then says `codeRedeemed`, while `initialized` is true.

## Settings

For Admins. Every area works alike, and [api.md](api.md) has the forms.

- An answer has the `version` of its area. Send it as `expectedVersion`. `conflict` means that somebody was faster: read again and show what changed.
- A secret is never sent back, only `isSet` and `isReadable`. Leave its field out to keep it. Otherwise send `{ action: "replace", value }` or `{ action: "clear" }`.
- `origin` is `default`, `environment` (taken over once) or `stored`.
- Without `SETTINGS_ENCRYPTION_KEY` nobody can change the models, the token of GitHub or the sign-in. `canChange` is false there: show them as read-only. The workspace and the runtime can always be changed.
- Take every list from the answer, never from the code: `providers`, `profiles`, `roles` and `approvedBaseUrls` of `getModelSettings`. `builtIn`, `builtInBaseUrl` and `defaults` say what a reset brings back.
- `effective` of `getRuntimeSettings` differs from `values` where the deployment allows less. Say so beside the setting.
- A change applies to the next sign-in, model call, reading of GitHub or scheduled work. There is no restart and nothing to wait for.
- A test of a provider, of GitHub or of the client at Google stores nothing. Offer it before saving.
- Replacing the sign-in takes two steps: `prepareSignInSettings`, then navigate to `/api/auth/google/activation`. Everybody uses the present one until the Admin came back.
- `embedding` of `getModelSettings` is the model behind the search. `isIndexed` is false while its index is built or cannot be built, and the earlier index answers. Say before a change that the index is built anew, and that a provider can charge for it.
- One of the `providers` is the server itself: its `baseUrl` is null, and it has no key, no test and no list. Offer a provider only for the `modelTypes` that it has, and leave out a type that you do not know.
- `getModelSettings` has five roles: `provider`, `investigator`, `skeptic`, `dream` and `assistant`. The assistant only reads. In `getModelUsage` the `estimatedCostUsd` of a local model is 0, and null means unknown.

**Pause.** `pausePaidCalls` and `resumePaidCalls`. `getStatus` tells every member with the reason `paused`, and people go on working meanwhile. `getRuntime` and `listTasks` are for Admins. `listTasks` never lists or counts a private review.

**Impact and provenance.** `omitted` names each list that a limit shortened, `unlisted` counts the Beliefs just behind it, and `missing` names what is recorded and cannot be found. Say "at least" beside a count when `isComplete` is false. `via` of a Belief leads one step back towards the start.

**Answers of the assistant.** A model wrote the text from what sources say, so treat it as foreign. Simple Markdown is fine. The server changes nothing in it but the citations, so the safety of links lies with the client: show no HTML of it, load no image and open no address that it names. Only `citations` lead somewhere. First replace each `[[cite:N]]` with a link to the entry of that number, and each `[[cite:?]]` with a visible sign that no evidence backs that place. Then read the rest as Markdown. A plain `[1]` is part of the text. A valid citation shows which record was read, not that the record proves the sentence. A member can have two answers written at once.

## Setup of the workspace

`completeSetup` records that an Admin finished the setup. It is no judgment about the knowledge, so do not call the workspace ready, complete or verified because of it.

- **Recommend guidance first, and let people skip it.** A document with the team's rules is what later findings are compared with. `steps.guidance.state` is `open` while none is marked as guidance. `needs` then offers `addDocument`, and also `setDocument` if a document is there that could be marked. `documents` and `guidanceDocuments` count both.
- **Skipping needs no request.** The step stays in `outstanding`, also after the completion, so you can offer it later in the same way. Documents can be added at any time.
- **What the button needs** is one of these: a document, a repository that GitHub lets the server read, or a Belief that is already there. `completionBlock` is `no_input` without any of them. It never waits for the model, an investigation or a finding.
- **The personal welcome is separate.** A new member finds the setup done and gets only the own welcome. Nothing that a member does resets the setup.

## Screens of the prototype

| Screen | Operations | Fields and notes |
|---|---|---|
| Sidebar, account | `getSession`, `listMembers`, `countFindings`, `listTopics` | Badge: `unread` of `countFindings` with `delivery: "notify"`. Pins: `listTopics` with `pinned: true`. The account menu shows `member` and signs out. |
| Setup of the workspace | `getSetup`, `completeSetup` | `steps` with `state` and `needs`: what helps, who can do it and which operation does it. `canComplete` and `completionBlock` for the button. One input is enough, no step has to be done. See [below](#setup-of-the-workspace). |
| Personal welcome | `getOnboarding`, `acknowledgeOnboarding`, `updateProfile` | `isFirstVisit`, `missingProfileFields`. |
| Members, groups | `searchMembers`, `getMember`, `updateMember`, `listGroups`, `createGroup`, `updateGroup`, `deleteGroup`, `addGroupMember`, `removeGroupMember` | Everybody reads, Admins change. A group labels people and changes no access. |
| Workspace settings | `getWorkspace`, `updateWorkspace`, `listSettings`, `listSettingsChanges` | Who changed what and when, without the values. |
| Models and usage | `getModelSettings`, `updateModelSettings`, `setModelCredential`, `testModelProvider`, `listProviderModels`, `getModelPrices`, `updateModelPrices`, `getModelUsage` | `roles[].problem` names what is missing, and `notices` what nobody knows. The first usable model leaves paid calls paused with `waiting_for_start`: offer `resumePaidCalls` as a step of its own. See [below](#models). Usage leaves out the private reviews and says so, so the bill can be higher. |
| Runtime | `getRuntime`, `listTasks`, `pausePaidCalls`, `resumePaidCalls`, `triggerWork`, `getRuntimeSettings`, `updateRuntimeSettings` | `waitsFor` says why a task does not run. `retry` names the operation that tries it again. |
| Status, empty Inbox | `getStatus` | Each part has `state`, `reason` and `action`. Translate the codes, and poll after its own `pollSeconds`. Neither an empty Inbox nor an idle investigation means that everything agrees. `review` is `withheld`: whether a question waits for its review is private. |
| Inbox (提醒) | `listFindings` with `delivery: "notify"` | `question` is the title. `isRead`, `topics[]` (can be empty), `commentCount`, `publishedAt`. |
| All findings (全部发现) | `listFindings`, `countFindings` | Same filters for both: `delivery`, `classification`, `status`, `unread`, `topic`, `untagged`, `participant`, `from`, `to`, `text`. `sort` is `newest` or `oldest`. |
| Finding, evidence (参考依据) | `getTicket` | `cited[]`: `belief.kind`, `belief.claim`, `sources[].location` with `sources[].ref.locator`, `isActive`. See [Beliefs, time and Tickets](#beliefs-time-and-tickets). `reason` is the paragraph below the question. |
| Mark as read | `markFindings` | Opening a finding marks nothing. Send it when the screen opens one. Takes up to 200 IDs. |
| Finding, discussion (动态) | `getTicket`, `addComment` | `discussion[]` has no IDs. Turns are only added at the end, so the index is a stable key. Mention picker: `members`. Citation picker: `listBeliefs` with `text`. |
| Finding, timeline | `getTicket`, `getTicketTrace` | Asked: `judgment`. Review: `trace.review`. Resolved: `resolution`. Reused: `trace.reuse[]` with `headline` and `assessment`. |
| Confirm the conclusion (确认并提交反馈) | `resolveTicket`, `retryResolution` | `resolution.processing.state`, `beliefs[]` with their claims, `canRetry`, `lastFailure`. |
| Analysis drawer (分析过程) | `getJudgment` | See [below](#analysis-drawer). |
| Source drawer (原始证据) | `getSourceFragment`, `getSource` | `lines[]` with `number`, `text`, `isCited`. A citation of a whole source has no `locator`, and then no line is marked. `source.origin`, `captured_at`, `content_hash`, `coverage`. Other uses: `citedBy[]`. |
| Knowledge (团队认知库) | `listBeliefs` | `counts` for the tabs. Archive: `state: "retired"`. Origin: `origins[]`, empty for an inference. |
| Belief | `getBelief` | `created`, `retired`, `belief.retirement`, `replacedBy`, `replaces[]`, `premises[]`, `sources[]`, `citedBy[]`, `findings[]`. |
| All Topics (全部主题) | `listTopics`, `pinTopic` | `findings`, `beliefs.active`, `beliefs.retired`, `unreadPriority`, `isPinned`. |
| Activity (核查动态) | `listActivity`, `listJudgments` | 核查记录 `investigation`, 数据同步 `intake`, 约定沉淀 `feedback`, 自动整理 `maintenance`, and `publication`. `counts` ignore the filter. `judgmentId`, `ticketIds`, `beliefs` and `intake` are the links. |
| Search (⌘K) | `search` | Four lists with totals. The jumps to pages belong to the client. |
| Data sources, GitHub PR | `listRepositories`, `getRepository`, `addRepository`, `setRepository`, `checkRepository`, `syncRepository`, `backfillRepository`, `archiveRepository`, `restoreRepository`, `listPullRequests`, `getPullRequest`, `retryPullRequest`, `discoverRepositories`, `inspectRepository`, `readMaterial`, `importPullRequest`, `getIngestionProgress` | Show `status`: one `state`, its `reason` and `until`. Do not derive it from the other fields. `allowedActions` names the buttons for this person now, and is empty for a Member. Archived ones only come with `archived: true`. There is no rename: another repository is another subscription. `continuousSync` is a setting: without it imports go on. Disabling and archiving are management: both pause the sync and every waiting import, and a restored one stays disabled. Only an import by its address after that lets one pull request run. Preview with `readMaterial`, which takes nothing in and is for Admins unless it is taken in already, and import with the `headRevision` that was shown. Show the counts of `getIngestionProgress` without a percentage. `/sources/github?repository=<owner/name>&pullRequest=<number>` opens a repository or one pull request, so any progress can link to it. |
| Data sources, documents | `getIntakeCapabilities`, `listDocuments`, `previewDocument`, `addDocument`, `addDocumentVersion`, `getDocumentVersion`, `setDocument`, `retryDocumentVersion` | `status` and `allowedActions` as above, and the state of a document is that of `versions[0]`. Compare the file size with `documents.maxBytes` before an upload. `base64Of(file)` from `@/api/document-file` gives the body. |

### Models

`ModelProvidersPanel` in `web/src/features/model-providers/` holds the whole way: add a provider, test, choose a model, activate, start paid work, and choose the model for the search. It needs no props and fits any page for Admins. `ModelsPage` is only its frame at `/settings/models`, until a page with all settings has it as its section. Then that section renders the panel, and `models-page.tsx` with its route and its menu entry goes. Prices, addresses, profiles and the number of concurrent calls are not part of it.

To check it, with `bun run dev:fixtures` and `pnpm dev`:

- [ ] Add a provider: a key with the word `refuse` is refused, another one is listed. The key is gone from the field and in no answer.
- [ ] Choose a model: search by name and by ID, sort by price, refresh, type an ID that is not listed.
- [ ] A model without tools can be chosen for Provider and Dream and not for the other tasks. An unknown price is never shown as free.
- [ ] *All tasks* changes the default and leaves a task with a model of its own alone. *Only some tasks* leaves the default alone.
- [ ] A provider in use can lose its key and cannot be removed.
- [ ] Pause, and start again with the confirmation. Opening the page, testing and choosing send nothing to a model.
- [ ] A Member sees no menu entry and no settings. Two Admins: the second save of an old version is a conflict.
- [ ] Keyboard alone, a narrow screen, dark mode.

### Analysis drawer

| Prototype | Field of `getJudgment` |
|---|---|
| 触发来源 | `results[].seed` and `results[].belief` |
| 关联结论 | `results[].outputs[]`, `inferred` or `review`. `results[].assessment` is `aligned` only if that was recorded with evidence. |
| 采用的依据 | `runs[].evidence[]` with `stage: "adopted"`. `observed` is the state that the run saw |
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
| Permissions of a group | `groupIds`, `listGroups` | A group labels people. It gives no access and changes no finding. |
| Topic of a Belief, 查看同主题认知 | The Topics of its `findings[]` | Topics belong to findings. |
| Topics with zero findings | An empty state | Only active Topics exist. One becomes active with the second published finding. |
| 待核实 on an inference | `kind` and `confidence` | No Belief waits for a confirmation. |
| Notification sent, monitoring after publication | Leave them out | No such event is recorded. |
| Install the GitHub App, manage permissions | `access.status`, `testGitHubSettings`, `updateGitHubSettings` | The server holds one token or none, and an Admin can test and change it. |
| Other branches, open, draft or bot PRs, path filters | Leave them out | Merged pull requests into the main branch only. |
| 最近 20 个 PR | `backfillRepository` with `since` and `until` | A backfill is a period, not a number. |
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
| R8 | `getBelief`: `created`, `retired`, `belief.retirement`, `replacedBy`, `replaces[]`. What a run saw is `observed` in `getJudgment` and `getTicketTrace`. |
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
