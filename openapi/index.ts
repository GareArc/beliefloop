export * from "./sdk/index.js"
export { client } from "./sdk/client.gen.js"
export { createClient, createConfig, type Client, type Config } from "./sdk/client/index.js"
// It takes the place of the generated function of the same name.
export { askAssistant, StreamInterruptedError } from "./ask-assistant.js"
