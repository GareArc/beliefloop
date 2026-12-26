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
