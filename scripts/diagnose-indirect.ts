// Reconstructs recorded runs of an indirect case from their run files. Calls no model and no database.
//   bun scripts/diagnose-indirect.ts <run.json>...        Prints JSON, one reconstruction per run that has the focal Seed
import { basename } from "node:path"
import { reconstruct } from "../evals/investigator/diagnostics/trace"
import { AMBER } from "../evals/investigator/diagnostics/chains"
import type { FrozenCorpus, RunRecord } from "../evals/investigator/evaluation"

const corpus = (await Bun.file(new URL("../evals/investigator/corpus.json", import.meta.url)).json()) as FrozenCorpus
const all = []
for (const path of Bun.argv.slice(2)) {
  const found = reconstruct((await Bun.file(path).json()) as RunRecord, corpus, AMBER)
  if (found) all.push({ file: basename(path), ...found })
}
console.log(JSON.stringify(all, null, 1))
