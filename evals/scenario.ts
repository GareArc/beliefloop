import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { z } from "zod"
import { PreparedSource, Source } from "../contracts"

const Manifest = z.array(Source.omit({ content_hash: true }).extend({ file: z.string().regex(/^[\w.-]+$/) }))

export async function loadInputs(scenario: string): Promise<{ captures: PreparedSource[]; reply: string }> {
  const directory = new URL(`./${scenario}/inputs/`, import.meta.url)
  const manifest = Manifest.parse(JSON.parse(await readFile(new URL("manifest.json", directory), "utf8")))
  const captures = await Promise.all(
    manifest.map(async ({ file, ...metadata }) => {
      const bytes = new Uint8Array(await readFile(new URL(file, directory)))
      const content_hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`
      return PreparedSource.parse({ source: { ...metadata, content_hash }, bytes })
    }),
  )
  return { captures, reply: (await readFile(new URL("reply.txt", directory), "utf8")).trim() }
}
