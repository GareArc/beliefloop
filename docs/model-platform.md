# Model platform

BeliefLoop owns how it reaches models. A provider such as DeepSeek or OpenRouter is one entry in a list, and none of them is required. The first part is for the Admin who sets models up, the second for whoever works on the code. [Deployment](deployment.md#6-set-up-the-workspace) and [paid work](paid-work.md) say more for operators.

## Setting up a model

An Admin opens **Models** in the workspace menu, at `/settings/models`:

1. **Add provider**, choose one, enter its key, **Save and test**. The test asks for the list of models. It runs none and costs nothing.
2. **Choose a model**: search by name or ID, sort by price, and look at context, tools and price. A name that is not in the list can be typed.
3. **Save and activate** for all tasks, or for some of them. One default is enough. A task with a model of its own keeps it.
4. **Start paid work**, only the first time. See [below](#a-model-that-is-ready-is-no-permission-to-pay).

No restart and no change of Docker is needed. What the test tells apart:

| Proven by | What |
|---|---|
| **Test connection** | The address answers and takes the key. OpenRouter checks the key by itself. For the others, the list of models is the check |
| The list of models | The model exists for this account. An unlisted model gets a warning, and nothing replaces it |
| The first real call, or [`smoke:generation`](#working-on-it-locally) | That the model really answers with tools and JSON. **A connection never proves this**, and no button runs a model |

### Providers

The table says what this version does. **No provider except DeepSeek was called for real with it**, and DeepSeek not since these providers were added. The tests use simulated vendors.

| Kind | Address | Key | List of models | Limits and prices | JSON | Embeddings |
|---|---|---|---|---|---|---|
| DeepSeek | Built in | Yes | Names | Known for the models in the code. No price | JSON mode | None |
| OpenRouter | Built in | Yes | What the account may use | From the list, with prices | By model | One known, others typed |
| OpenAI | Built in | Yes | Names | Known for `gpt-6-luna`. No price | Schema | Two known |
| Alibaba Cloud Model Studio (Qwen) | Built in: Singapore, Beijing, Hong Kong | Yes, for one region | None. Three models are offered, and others can be typed | Known for these three. No price | JSON mode | Two known |
| Local or self-hosted | Approved by the operator | Optional | Names, if the server has a list | Unknown until entered | Tried with a schema | Typed |
| **This server** | None | None | The models that it can run | Costs nothing | Writes no text | One |
| Other (OpenAI-compatible) | Approved by the operator | Yes | Names, if there is a list | Unknown until entered | Tried with a schema | Typed |

**OpenRouter.** Create a key at openrouter.ai and set a limit for it there. The list is the one for your account (`/models/user`), so what your privacy settings and allowed providers exclude does not appear. If that list cannot be read, no public list takes its place. A request asks OpenRouter to use only vendors that support everything in it, and it names one model without an alternative.

**Qwen.** Create the key in Model Studio and choose the address of **the same region**. `qwen-flash` and `qwen3.5-flash` are candidates for a low price. Alibaba now also gives each workspace an address of its own, such as `https://<workspace>.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1`. The operator approves such an address with `MODEL_ENDPOINT_ALLOWLIST`. Prices depend on the length of a request there, so enter one only as an estimate.

**OpenAI.** GPT-5 Nano was shut down, so `gpt-6-luna` is offered as the small model. The names in the list say nothing about limits.

**A local server**, such as Ollama, vLLM or LM Studio: the operator adds its address, for example `MODEL_ENDPOINT_ALLOWLIST=http://10.0.0.5:11434/v1`. In Compose, `localhost` is the container of the app. Enter the context length of the model, because many servers cut a long request without an error.

### The model for the search

A search compares the meaning of texts as vectors, which an embedding model makes. Out of the box that is a small model **on this server**. It needs no key and costs nothing, so nobody has to change it. **Search > Change…** offers the others. A model that this version does not know needs its number of dimensions, as its documentation names it.

- Vectors of two models cannot be compared, so another model gets **a new index**. It is built in the background, in every running server. Until then the earlier index answers and takes in new Beliefs with its own model, also if the new one fails.
- At a provider that charges, the index sends the text of every Belief once, and later each new Belief and each search. The number of texts is not limited by a call budget outside of runs. The pause of paid calls holds for it.
- **If the first paid model is one for the search**, paid calls are paused as [below](#a-model-that-is-ready-is-no-permission-to-pay). If a task has a working model already, the index starts at once.
- Another address of its provider counts as another model, because nobody knows what answers there. Until the new index is ready, a search then compares words only.
- If an Admin goes back to the earlier model while the new index is built, the earlier index stays in use.
- A refused key or vectors of another length are tried again every five minutes. A provider that is down is tried again after 1, 2, 4 seconds and so on, up to once a minute. Any change of the settings of the models tries at once.
- What was embedded is kept until it is stored, so a failure costs nothing twice. A restart of the server before the snapshot is stored starts from the beginning. With several servers each builds and pays for an index of its own, and one of them stays.

### What a model has to be able to do

| Task | Needs |
|---|---|
| Provider, which reads sources, and Dream | JSON |
| Investigator, Skeptic, assistant | JSON and tools |

A model that is **known** to lack one of these is refused for the task. If nobody knows, it is allowed with a notice. An Admin can enter what is known. A request can be as large as the context, at two bytes for each token and at most 1 MiB. If the context is unknown it is 256 KiB, so enter it if long sources are to be read. A smaller context gets a notice, because a longer source is then refused. The answer is limited to what the model can write and what fits into its context. If its limit is unknown, 32,768 tokens are assumed.

### A model that is ready is no permission to pay

Storing a key, choosing a model and allowing paid work are three steps. A change that makes a model usable while no role has one, such as the **first** one, also pauses paid calls with the reason `waiting_for_start`, so nothing that was imported before is sent. An Admin starts the work with `resumePaidCalls`. A reset that makes the first model usable does the same, and so does the first paid model for the search while no role has a model. Only an Admin ends this pause, also when the change that caused it was then refused. This happens again when the only key was cleared and another is stored.

- Changing or adding a model later neither starts nor ends a pause. Work that was running goes on with the new model.
- A key in the environment of a new installation is the operator's decision. It is taken over at the first start as before, without a pause.

### If something does not work

| What you see | What to do |
|---|---|
| *Refused* | The key is wrong, was withdrawn or belongs to another region. Some keys may not read the list of models |
| *No credit*, or work stops with it | Add credit or raise the limit of the key at the provider. Then store the key again, or restart |
| *Too many requests* | Wait a minute. Calls repeat it by themselves, up to three times |
| *No answer* | The provider is down or not reachable from the server. What is configured stays |
| *Address has moved* | The endpoint sent a redirect. No key follows one. Correct the address |
| *No list of models* | Normal for some servers. Type the name of the model |
| An address is refused | The operator adds it to `MODEL_ENDPOINT_ALLOWLIST` and restarts |
| *No longer offered* | The provider ended the model or excludes it for your account. Choose another one. Calls fail until then |
| A model cannot be chosen for a task | It is known to lack tools or JSON |
| Answers are malformed or cut off | The model does not keep to JSON, or its limits are wrong. Enter the limits or choose another model |
| *Price unknown* | Enter a price with `updateModelPrices`. Without one there is no estimate, and nothing else changes |

## Who does what

```
Roles, Providers, assistant          say what they need: instructions, tools, schema, limits
  -> ports in contracts/model.ts     ModelGateway, TextGateway, EmbeddingModel
  -> model platform                  which provider, model and key; budget, pause, retries, usage, price, Trace
  -> provider                        address, authentication, request and answer of one vendor
  -> API of the vendor
```

| Part | Where | Owns |
|---|---|---|
| Harness | The modules of the roles | Context, tools, the order of steps, instructions, semantic repair. It never sees a provider, a model name or a key |
| Definitions | [providers.ts](../backend/src/modules/models/providers.ts) | What the platform has to know about a provider, a model and its capabilities. No vendor is named |
| Configuration | [config.ts](../backend/src/modules/models/config.ts), [overrides.ts](../backend/src/modules/models/overrides.ts), [settings.ts](../backend/src/modules/models/settings.ts) | The catalog, what an Admin changes, sealed keys, approved addresses, which model a role has |
| Defaults | [defaults.ts](../backend/src/infrastructure/models/providers/defaults.ts) | What a new deployment starts with. There is no file to edit: an Admin changes all of it in the settings |
| Execution | [generation.ts](../backend/src/infrastructure/models/generation.ts), [embedding.ts](../backend/src/infrastructure/models/embedding.ts), [local-embedding.ts](../backend/src/infrastructure/models/local-embedding.ts), [calls.ts](../backend/src/infrastructure/models/calls.ts) | One physical call at a time, for every provider alike |
| Directory | [directory.ts](../backend/src/infrastructure/models/directory.ts) | Tests a key and reads the list of models. It runs no model |
| Providers | [providers/](../backend/src/infrastructure/models/providers/index.ts) | Everything that is particular about a vendor. The SDK of a vendor is imported only here |

A module without a Harness, such as a Provider that reads a source, uses the same ports. [boundaries.test.ts](../backend/tests/contract/boundaries.test.ts) holds the directions: no cognitive module imports the platform, only the providers import a vendor SDK, a provider knows neither settings nor roles, and no other source file names a vendor.

## Which model a role gets

`ModelSettings.resolve(role)` answers for **each physical call**, from the stored settings. The first line that applies wins:

1. The profile that an Admin assigned to the role.
2. The built-in profile of the role. Only `provider`, the reading of sources, has one, because it sends whole documents.
3. The default profile that an Admin chose.
4. The built-in default.

A profile names a provider, a model, a request limit and what is known about the model. What an Admin stored for a profile comes before its built-in values. One default is enough to work: no role has to be configured.

A change needs no restart, because nothing is cached. The next call of every process uses it. A call that was sent ends with the provider, model and key it began with, and its trace names what really ran. So does the record of every earlier call.

The embedding belongs to no role. `ModelSettings.embedding()` names it, and the memory asks for it before each search and each sync. `VectorSpace` says which vectors belong together, and holds a digest of the address of a remote provider.

## Keys and addresses

- A key is sealed in the database and belongs to one provider name. No answer, log or trace holds one, only when it was stored and by whom. It can be replaced and cleared.
- A client is made for each call and holds one key. No two providers share one.
- An address has to be approved. The operator does that with `MODEL_ENDPOINT_ALLOWLIST`. The official addresses of a vendor stand in the code and count for providers of that kind only, so no other provider can send a key there. When the address of a provider changes, its key has to be entered again or kept on purpose. Redirects are never followed.
- An added provider can be removed once none of its models is in use, also not for the search. Its key goes with it.
- What a vendor writes in an error is never passed on.

## Lists of models

A list is read from the provider when an Admin opens or refreshes it, or chooses a model. There is no copy in the database and none in the code. One process keeps an answer for five minutes, for one kind, address and key, so another key never sees it. A failure is not kept. Models that do not write text are left out.

What is known about a chosen model is **stored with its profile**: context, longest answer, tools, JSON and price. So a call or a restart never waits for a list, and an outage of the list destroys nothing. Choosing the model again reads it anew. The first of these that says something wins, field by field: what an Admin entered, what the provider says, what the built-in profile says, what the code knows about the model, and what holds for all models of the kind.

## Usage, prices and budgets

Every provider goes through the same accounting. A provider only says how to read the usage field of its vendor.

- A charge names the provider and the model that ran, input, cached, output and reasoning tokens. Cached tokens are part of the input and reasoning tokens are part of the output, so neither is added again. What a vendor does not report is null.
- `estimatedCost` follows from the tokens and the price that was in force. `reportedCost` is what the vendor says it charged. Both are US dollars, and neither replaces the other. An unknown cost is left out. It is never zero.
- Prices are US dollars per million tokens. OpenRouter names them for one token as a decimal text, and the point is moved in that text, so nothing is rounded.
- A call is recorded under the name that the provider answers with, which can be a dated one. If the provider named no price itself, a price has to be entered for that name, as the usage shows it. Otherwise the cost stays unknown.
- The price of a call is the one that an Admin entered, or else the one that the provider named when the model was chosen, or else unknown. If the provider has more prices for a model, such as for long requests or for each request, its price is shown and not used for an estimate. A model is free only if its provider says zero.
- The hard limits count **calls**, and time. Tokens are a soft limit. No limit is an amount of money, so an unknown price cannot get around one, and a call without reported usage still counts. **If a spending limit is added, it has to refuse a call whose price is unknown.**
- The pause of paid calls stands in the `fetch` that each provider receives, so a provider cannot get around it.

## Adding a provider

If it speaks the protocol of OpenAI, no code is needed: add it as *Other (OpenAI-compatible)*.

To offer such a vendor with its address and its models, add an entry to [presets.ts](../backend/src/infrastructure/models/providers/presets.ts). It is data for `openAICompatibleProvider`: label, addresses, known models of each type, and `adjust` where a request has to differ. [openrouter.ts](../backend/src/infrastructure/models/providers/openrouter.ts) shows one with a list, a check of the key and a cost of its own.

For another protocol:

1. Write one file in [providers/](../backend/src/infrastructure/models/providers/index.ts) with a `ProviderAdapter`: its ID and label, default name and address, and one part for each type of model that it serves. `generation` says what holds for all its models, and has `connect`, which returns a model of the AI SDK, and `readUsage`. Add `readCost` or `models`, the list of models, only if the vendor offers it. Without a list, a name is typed. If the list takes the key in another way than as a bearer token, say so with `headersWith`. `embedding` has a `connect` too, and says how many texts one call takes.
2. Send every request through the `fetch` that `connect` receives.
3. Add it to `PROVIDERS`.
4. Run `bun test tests/unit/models`. [providers.test.ts](../backend/tests/unit/models/providers.test.ts) runs every registered provider through the same checks.

Leave unknown what the vendor does not say. An endpoint that speaks a protocol does not thereby support tools, schemas or a list.

[mock-provider.ts](../backend/tests/mock-provider.ts) is such a provider without HTTP and with a usage format of its own. The tests run roles on it, also as the only registered provider.

## What else could be added

**Another type of model is another part.** Generation and embedding each have a part in `ProviderAdapter`, a gateway that runs it, a port in [contracts/model.ts](../contracts/model.ts), a value of `ModelType` and a choice in the settings. The provider, its key, its address and its place in **Models** are the same for all types. So a new type needs these five and no second way to configure models.

None of the following is built, and there is no interface that waits for it. Another kind of model can share configuration, keys, approved addresses, the pause, the call budget and Trace. It should not be forced into the same call:

| Kind | Shares | Needs of its own |
|---|---|---|
| Judgment model, such as a scorer | All of the above | A port that takes a claim with its evidence and returns a verdict. Its provider returns no model of the AI SDK |
| Agent runtime, such as a coding agent | Selection for a role, keys, pause, Trace | A port for a whole session. It counts its calls itself, so the budget has to be enforced around the session |
| Local inference over HTTP | Everything. It is a provider of today with an approved address | Nothing |
| Local inference in the process | Selection and Trace | An implementation like that of the [local embedding](../backend/src/infrastructure/models/local-embedding.ts), without a key, an address or a cost |

## Working on it locally

- `bun test tests/unit/models` and `bun test tests/integration/models-api.test.ts tests/integration/embedding-settings.test.ts` use simulated vendors on localhost. They cost nothing.
- `bun run smoke:generation` calls a real model twice and **costs money**. Nothing else in the test commands does. It asks an invented question with a tool and a schema, so it shows whether a model does what the roles need. For another provider: `SMOKE_PROVIDER=openrouter SMOKE_MODEL=<id> SMOKE_API_KEY=<key> bun run smoke:generation`, with `SMOKE_BASE_URL` for an address of your own. It never runs by itself.
- For the screen, run `bun run dev:fixtures` in `backend/` and `pnpm dev` in `web/`.

## Known limits

- One request goes to one model. Nothing is chosen, routed or replaced automatically.
- No limit is an amount of money. The limits count calls.
- One profile name stands for one model everywhere. Two tasks with other limits for the same model need two profiles.
- A model that OpenRouter serves through several vendors can behave differently from call to call. The trace names the model that answered, not the vendor.
- The index of a remote embedding is built whole, and its price is not shown before. If the server restarts while it is built, it begins again. After any other failure it goes on with what it has.
- The thinking of Qwen is switched off, because it promises JSON only without it.
- A list with more than 100 matches shows the first 100. Search to see the others.
