import * as sdk from "./sdk/index.js"
import { streamed } from "./stream.js"

export * from "./sdk/index.js"
export { client } from "./sdk/client.gen.js"
export { createClient, createConfig, type Client, type Config } from "./sdk/client/index.js"
export { StreamInterruptedError } from "./stream.js"

// One line for each operation that answers with events. It takes the place of the generated function of the same name.
export const askAssistant = /* @__PURE__ */ streamed<sdk.AskAssistantData, sdk.AskAssistantResponses, sdk.AskAssistantErrors>(sdk.askAssistant)
