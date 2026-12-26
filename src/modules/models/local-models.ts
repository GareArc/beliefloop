// What each supported local model needs. A name alone does not say how to prepare its input or pool its output.
export const LOCAL_MODELS = {
  "Xenova/multilingual-e5-small": {
    revision: "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
    weights: "q8",
    dimensions: 384,
    pooling: "mean",
    prefix: "query: ",
    maxTokens: 512,
  },
} as const
export type LocalModelName = keyof typeof LOCAL_MODELS

export const LOCAL_PROVIDER = "transformers.js"
// What the recorded name of every model that runs on this machine begins with. No configured provider has a dot in its name,
// so a profile cannot pass for one.
export const LOCAL_MODEL_PREFIX = `${LOCAL_PROVIDER}/`
export const runsLocally = (model: string) => model.startsWith(LOCAL_MODEL_PREFIX)
