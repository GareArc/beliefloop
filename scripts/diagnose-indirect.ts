// Reconstructs recorded runs from their run files. Calls no model and no database.
//   bun scripts/diagnose-indirect.ts <run.json>...        Prints JSON, one reconstruction per run that has a known chain
import { basename } from "node:path"
import { chainOf } from "../evals/investigator/diagnostics/chains"
import { materialOf } from "../evals/investigator/diagnostics/material"
import { reconstruct } from "../evals/investigator/diagnostics/trace"
import type { RunRecord } from "../evals/investigator/evaluation"

const all = []
for (const path of Bun.argv.slice(2)) {
  const record = (await Bun.file(path).json()) as RunRecord & { experiment?: string; injected?: number; commit?: string }
  const chain = chainOf(record.scenario)
  if (!chain) continue
  const { whole } = await materialOf(record.experiment?.split("/")[0] ?? record.scenario)
  const found = reconstruct(record, whole, chain)
  const { experiment = null, injected = null, commit = null } = record
  if (found) all.push({ file: basename(path), experiment, injected, commit, chain: { ...chain, hop: chain.hop.source }, ...found })
}
console.log(JSON.stringify(all, null, 1))
