import { MockLanguageModelV4 } from "ai/test"
import type { ProviderAdapter } from "../src/infrastructure/models"

export type MockCall = { provider: string; baseUrl: string; apiKey: string | null; model: string }

// SIMULATED. A provider with a protocol of its own, which nothing but this file knows: no HTTP, another form of usage, and a
// cost that the vendor names. What works with it needs neither a real vendor nor the protocol of OpenAI.
export function mockProvider(overrides: Partial<NonNullable<ProviderAdapter["generation"]>> = {}) {
  const calls: MockCall[] = []
  const answers: (() => Promise<string> | string)[] = []
  const generation: NonNullable<ProviderAdapter["generation"]> = {
    knownModels: [],
    capabilities: { tools: false },
    connect: ({ fetch: _, structuredOutput: __, ...call }) =>
      new MockLanguageModelV4({
        provider: call.provider,
        modelId: call.model,
        async doGenerate() {
          calls.push(call)
          const text = await (answers.shift() ?? (() => '{"answer":"yes"}'))()
          return {
            content: [{ type: "text", text }],
            finishReason: { unified: "stop", raw: "done" },
            usage: { inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 3, text: 3, reasoning: 0 }, raw: { read: 7, written: 3, usd: 0.25 } },
            response: { modelId: call.model },
            warnings: [],
          }
        },
      }),
    readUsage(raw) {
      const { read, written } = raw as { read: number; written: number }
      return { inputTokens: read, cachedInputTokens: null, outputTokens: written, reasoningTokens: null, totalTokens: read + written }
    },
    readCost: raw => (raw as { usd: number }).usd,
    ...overrides,
  }
  const provider: ProviderAdapter = { id: "mock", label: "Mock", defaultName: null, defaultBaseUrl: "https://mock.example.com", otherBaseUrls: [], needsKey: true, generation }
  return { provider, calls, answers }
}
