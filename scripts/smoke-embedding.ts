// Loads the default local embedding model on CPU. The first run downloads the weights from Hugging Face.
import { pipeline } from "@huggingface/transformers"

const MODEL = "Xenova/multilingual-e5-small"
const DIMENSIONS = 384
const TEXTS = ["query: Published items are public by default", "query: 发布后默认公开"]

const startedAt = performance.now()
const extractor = await pipeline("feature-extraction", MODEL, { dtype: "q8", device: "cpu" })
const loadedAt = performance.now()
const vectors = (await extractor(TEXTS, { pooling: "mean", normalize: true })).tolist() as number[][]
const embeddedAt = performance.now()
await extractor.dispose()

const valid = vectors.every(vector => vector.length === DIMENSIONS && vector.every(Number.isFinite))
console.log(
  JSON.stringify({
    valid,
    model: MODEL,
    platform: `${process.platform}-${process.arch}`,
    bun: Bun.version,
    vectors: vectors.length,
    dimensions: vectors[0]?.length,
    loadMs: Math.round(loadedAt - startedAt),
    embedMs: Math.round(embeddedAt - loadedAt),
    rssMb: Math.round(process.memoryUsage().rss / 1e6),
  }),
)
process.exit(valid ? 0 : 1)
