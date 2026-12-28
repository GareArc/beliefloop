// Entries in the shape that https://openrouter.ai/docs/api/api-reference/models documents, with the fields that this version does
// not read among them. SIMULATED: the numbers are for tests and no statement about a price.
const architecture = { modality: "text->text", input_modalities: ["text"], output_modalities: ["text"], tokenizer: "Other", instruct_type: null }
const entry = { created: 1_760_000_000, description: "", per_request_limits: null, default_parameters: {}, expiration_date: null, architecture }

export const OPENROUTER_MODELS = [
  {
    ...entry,
    id: "qwen/qwen3.5-flash",
    canonical_slug: "qwen/qwen3.5-flash-20260224",
    name: "Qwen: Qwen3.5 Flash",
    context_length: 1_000_000,
    architecture: { ...architecture, modality: "text+image->text", input_modalities: ["text", "image"] },
    pricing: { prompt: "0.0000001", completion: "0.0000004", request: "0", image: "0" },
    top_provider: { context_length: 1_000_000, max_completion_tokens: 65_536, is_moderated: false },
    supported_parameters: ["max_tokens", "response_format", "structured_outputs", "tool_choice", "tools"],
  },
  {
    ...entry,
    id: "openai/gpt-6-luna",
    name: "OpenAI: GPT-6 Luna",
    context_length: 1_050_000,
    // Reasoning costs what the output costs, and the cache less.
    pricing: { prompt: "1e-7", completion: "5e-7", internal_reasoning: "5e-7", input_cache_read: "1e-8" },
    top_provider: { max_completion_tokens: 128_000 },
    supported_parameters: ["max_tokens", "response_format", "structured_outputs", "tools"],
  },
  {
    ...entry,
    id: "example/open-small:free",
    name: "Example: Open Small (free)",
    context_length: 32_768,
    pricing: { prompt: "0", completion: "0" },
    top_provider: { max_completion_tokens: null },
    supported_parameters: ["max_tokens", "response_format"],
    expiration_date: "2027-02-01",
  },
  // Chooses a model by itself, so it has no price of its own.
  { ...entry, id: "openrouter/auto", name: "Auto Router", context_length: 2_000_000, pricing: { prompt: "-1", completion: "-1" }, top_provider: { max_completion_tokens: null }, supported_parameters: null },
  { ...entry, id: "example/painter", name: "Example: Painter", context_length: 4_096, architecture: { ...architecture, output_modalities: ["image"] }, pricing: { prompt: "0.000001", completion: "0.000001" }, top_provider: {}, supported_parameters: [] },
] as Record<string, unknown>[]
