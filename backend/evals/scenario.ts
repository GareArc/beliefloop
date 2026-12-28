import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { z } from "zod"
import { Id, PreparedSource, Source, Text } from "@beliefloop/contracts"

const Manifest = z.array(Source.omit({ content_hash: true }).extend({ file: z.string().regex(/^[\w.-]+$/) }))
const Replies = z.record(Id, Text)

export type ScenarioInputs = { captures: PreparedSource[]; replies: Record<string, string> }

export async function loadInputs(scenario: string): Promise<ScenarioInputs> {
  const directory = new URL(`./${scenario}/inputs/`, import.meta.url)
  const json = async (file: string) => JSON.parse(await readFile(new URL(file, directory), "utf8"))
  const captures = await Promise.all(
    Manifest.parse(await json("manifest.json")).map(async ({ file, ...metadata }) => {
      const bytes = new Uint8Array(await readFile(new URL(file, directory)))
      const content_hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`
      return PreparedSource.parse({ source: { ...metadata, content_hash }, bytes })
    }),
  )
  return { captures, replies: Replies.parse(await json("replies.json")) }
}
