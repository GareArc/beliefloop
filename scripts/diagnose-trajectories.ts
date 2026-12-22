// Writes reconstructions (the output of diagnose-indirect.ts) as chronological Markdown. Holds fixture names, queries and
// the recorded answers of the Investigator. Holds no reasoning text and no provider response.
//   bun scripts/diagnose-trajectories.ts <title> <reconstructions.json>
import type { Reconstruction } from "../evals/investigator/diagnostics/trace"

type Named = Reconstruction & { file: string; experiment: string | null; chain: { focal: string; link: string; rule: string } }
const [title, path] = Bun.argv.slice(2)
const runs = (await Bun.file(path!).json()) as Named[]
const out = [`# ${title}`, "", "Generated. Ranks are positions in the returned list. `focal` marks calls made for the focal Seed.", ""]
const show = (value: unknown) => JSON.stringify(value)

for (const run of runs) {
  const { link, rule } = run.chain
  const { outcome, usage } = run as Named & { outcome: any }
  out.push(`## ${run.file.replace(".json", "")}`, "")
  out.push(`Run \`${run.run.runId}\`, ${run.run.scenario}, ${run.run.mode}. Focal ${run.focal}, link ${link}, rule ${rule}.`)
  out.push(`${usage.calls} model calls, ${usage.total} tokens (input ${usage.input}, cached ${usage.cached}, output ${usage.output}, reasoning ${usage.reasoning}), ${(usage.ms / 1000).toFixed(1)} s.`, "")
  out.push(`Projections: ${run.projections.map((each: any) => `${each.projection} at ${each.checkpoint} (${each.status})`).join(", ")}.`)
  out.push(`Plan for the focal Seed: ${show(run.plan)}`, "")
  for (const step of run.steps as any[]) {
    const mine = step.seeds.some((seed: string) => run.focal === seed || (run.seeds as any)[seed] === run.focal)
    const head = `- ${step.origin} ${step.round > 0 ? `round ${step.round} ` : ""}\`${step.tool}\` for ${step.seeds.join(", ")}${mine ? " (focal)" : ""}${step.status === "ok" ? "" : ` ${step.status}: ${step.problem}`}`
    if (step.searches.length === 0) out.push(`${head}: ${show(step.input)} gave ${[...step.read, ...step.sources].join(", ") || "nothing"}`)
    for (const search of step.searches) {
      const ranks = [link, rule].map(name => `${name} ${search.ranks[name] ?? "absent"}`).join(", ")
      out.push(`${head}: ${show(search.text)} gave ${search.hits.length} (${ranks})${step.origin === "initial" && !mine ? "" : `: ${search.hits.join(", ")}`}`)
    }
  }
  out.push("")
  for (const name of [link, rule]) {
    const stage = run.stages[name]!
    out.push(`- ${name}: ${stage.retrieved ? "retrieved" : "never retrieved by a search"}; ${stage.opened ? stage.opened.by : "not opened as a record"}; ${stage.firstVisible ? `visible from model call ${stage.firstVisible}` : "never visible to the model"}`)
  }
  if (outcome) {
    out.push(`- End: ${outcome.termination}, limit ${outcome.limit ?? "none"}, ${outcome.rounds} rounds, remaining ${show(outcome.remaining)}${outcome.repaired ? `, repaired ${show(outcome.repaired)}` : ""}`)
    out.push(`- Focal result: ${outcome.status}, ${outcome.comparison}. ${outcome.rationale ?? ""}`)
    for (const { name, why } of outcome.evidence) if (why) out.push(`  - set aside ${name}: ${why}`)
  } else out.push(`- No outcome was recorded: ${run.error}`)
  for (const review of run.reviewsOfUnit as any[]) out.push(`- Review for ${review.seed} (${review.delivery}): ${review.question}`)
  out.push("")
}
console.log(out.join("\n"))
