# Model platform

BeliefLoop owns how it reaches models. A provider such as DeepSeek is one entry in a list, and none of them is required. This page says who does what, how a role gets its model and how to add a provider. [Deployment](deployment.md#6-set-up-the-workspace) and [paid work](paid-work.md) are for operators.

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
| Configuration | [config.ts](../backend/src/modules/models/config.ts), [overrides.ts](../backend/src/modules/models/overrides.ts), [settings.ts](../backend/src/modules/models/settings.ts) | The catalog in models.yaml, what an Admin changes, sealed keys, approved addresses, which model a role has |
| Execution | [generation.ts](../backend/src/infrastructure/models/generation.ts), [calls.ts](../backend/src/infrastructure/models/calls.ts), [check.ts](../backend/src/infrastructure/models/check.ts) | One physical call at a time, for every provider alike |
| Providers | [providers/](../backend/src/infrastructure/models/providers/index.ts) | Everything that is particular about a vendor. The SDK of a vendor is imported only here |

A module without a Harness, such as a Provider that reads a source, uses the same ports. [boundaries.test.ts](../backend/tests/contract/boundaries.test.ts) holds the directions: no cognitive module imports the platform, only the providers import a vendor SDK, a provider knows neither settings nor roles, and no other source file names a vendor.

## Which model a role gets

`ModelSettings.resolve(role)` answers for **each physical call**, from the stored settings. The first line that applies wins:

1. The profile that an Admin assigned to the role.
2. The profile that models.yaml gives the role. Only `provider`, the reading of sources, has one, because it sends whole documents.
3. The default profile that an Admin chose.
4. The default profile of models.yaml.

A profile names a provider, a model and a request limit. What an Admin stored for a profile comes before models.yaml. One default is enough to work: no role has to be configured.

A change needs no restart, because nothing is cached. The next call of every process uses it. A call that was sent ends with the provider, model and key it began with, and its trace names what really ran. So does the record of every earlier call.

## Keys and addresses

- A key is sealed in the database and belongs to one provider name. No answer, log or trace holds one, only when it was stored and by whom. It can be replaced and cleared.
- A client is made for each call and holds one key. No two providers share one.
- An address has to be approved by the operator, in models.yaml or `MODEL_ENDPOINT_ALLOWLIST`. When the address of a provider changes, its key has to be entered again or kept on purpose. Redirects are never followed.
- What a vendor writes in an error is never passed on.

## Usage, prices and budgets

Every provider goes through the same accounting. A provider only says how to read the usage field of its vendor.

- A charge names the provider and the model that ran, input, cached, output and reasoning tokens. Cached tokens are part of the input and reasoning tokens are part of the output, so neither is added again. What a vendor does not report is null.
- `estimatedCost` follows from the tokens and the price that was in force. `reportedCost` is what the vendor says it charged. Both are US dollars, and neither replaces the other. An unknown cost is left out. It is never zero.
- Prices are US dollars per million tokens.
- The hard limits count **calls**, and time. Tokens are a soft limit. No limit is an amount of money, so an unknown price cannot get around one, and a call without reported usage still counts. **If a spending limit is added, it has to refuse a call whose price is unknown.**
- The pause of paid calls stands in the `fetch` that each provider receives, so a provider cannot get around it.

## Adding a provider

If it speaks the protocol of OpenAI, no code is needed: a profile with `adapter: openai-compatible`, a `provider` name and a `baseUrl` is enough.

For another protocol:

1. Write one file in [providers/](../backend/src/infrastructure/models/providers/index.ts) with a `GenerationProvider`: its ID and label, default name and address, what holds for all its models, `connect`, which returns a model of the AI SDK, and `readUsage`. Add `readCost` or `models`, the list of models, only if the vendor offers it. Without a list, a name is typed.
2. Send every request through the `fetch` that `connect` receives.
3. Add it to `PROVIDERS`.
4. Run `bun test tests/unit/models`. [providers.test.ts](../backend/tests/unit/models/providers.test.ts) runs every registered provider through the same checks.

Leave unknown what the vendor does not say. An endpoint that speaks a protocol does not thereby support tools, schemas or a list.

[mock-provider.ts](../backend/tests/mock-provider.ts) is such a provider without HTTP and with a usage format of its own. The tests run roles on it, also as the only registered provider.

## What else could be added

None of this is built, and there is no interface that waits for it. Another kind of model can share configuration, keys, approved addresses, the pause, the call budget and Trace. It should not be forced into the same call:

| Kind | Shares | Needs of its own |
|---|---|---|
| Judgment model, such as a scorer | All of the above | A port that takes a claim with its evidence and returns a verdict. Its provider returns no model of the AI SDK |
| Agent runtime, such as a coding agent | Selection for a role, keys, pause, Trace | A port for a whole session. It counts its calls itself, so the budget has to be enforced around the session |
| Local inference over HTTP | Everything. It is a provider of today with an approved address | Nothing |
| Local inference in the process | Selection and Trace | An implementation like that of the [local embedding](../backend/src/infrastructure/models/embedding.ts), without a key, an address or a cost |

`GenerationProvider` is about generation alone. Another kind gets its own type beside it once it exists, and what they then share can be drawn out of two real cases.

## Working on it locally

- `bun test tests/unit/models` and `bun test tests/integration/models-api.test.ts` use simulated vendors on localhost. They cost nothing.
- `bun run smoke:generation` calls a real model and **costs money**. Nothing else in the test commands does.
