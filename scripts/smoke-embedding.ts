// Runs the embedding profile of models.yaml, by default the local model on CPU. The first run downloads the weights from Hugging Face.
import { createModels, parseModelConfig } from "../src/infrastructure/models"

const TEXTS = ["Published items are public by default", "发布后默认公开"]
const TOLERANCE = 1e-5

const config = parseModelConfig(await Bun.file(new URL("../models.yaml", import.meta.url)).text())
const { embedding, close } = createModels(config, process.env)
const startedAt = performance.now()
const [alone] = (await embedding.embed([TEXTS[0]!], { outsideRun: true })).vectors
const firstAt = performance.now()
const { vectors } = await embedding.embed(TEXTS, { outsideRun: true })
const embeddedAt = performance.now()
await close()

// `embed` already checked the dimensions and that every value is finite.
const unitLength = vectors.every(vector => Math.abs(Math.hypot(...vector) - 1) < TOLERANCE)
const sameInBatch = vectors[0]!.every((value, index) => Math.abs(value - alone![index]!) < TOLERANCE)
const valid = unitLength && sameInBatch
console.log(
  JSON.stringify({
    valid,
    space: embedding.space,
    platform: `${process.platform}-${process.arch}`,
    bun: Bun.version,
    vectors: vectors.length,
    dimensions: vectors[0]!.length,
    unitLength,
    sameInBatch,
    loadAndFirstMs: Math.round(firstAt - startedAt),
    embedMs: Math.round(embeddedAt - firstAt),
    rssMb: Math.round(process.memoryUsage().rss / 1e6),
  }),
)
process.exit(valid ? 0 : 1)
