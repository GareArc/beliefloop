// Turns finished runs of `bun run investigate:demo --out <dir>` into the comparison of evals/duplicates. No model, no database.
//
//   bun scripts/duplicates.ts add <name> <dir>            writes evals/duplicates/runs/<name>.json from what the run recorded
//   bun scripts/duplicates.ts blind <file> <name> [...]   writes the questions in random order, without run, state or review
//   bun scripts/duplicates.ts count <readings> <name> …   counts, from a file with one reading per question ID
//
// A reading is what a person or another assessor wrote about a question: see evals/duplicates/count.ts.
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import type { Belief, SourceRef } from "../contracts"
import { citesBothSides, count, type Leaf, type Reading, wholeOnly } from "../evals/duplicates/count"
import type { createRunReport } from "./run-report"

type Report = ReturnType<typeof createRunReport>
type Recorded<K extends "candidates" | "tickets" | "judgments" | "origins" | "usage"> = Awaited<ReturnType<Report[K]>>
type Added = Awaited<ReturnType<typeof read>>

const RUNS = join(import.meta.dir, "../evals/duplicates/runs")
const json = async <T>(...path: string[]): Promise<T> => Bun.file(join(...path)).json()
const isAnswer = (location: string | undefined) => location?.startsWith("human-signal/") ?? false

async function read(name: string, directory: string) {
  const [run, candidates, tickets, beliefs, judgments, origins, usage] = await Promise.all([
    json<{ revision: string; seconds: number }>(directory, "run.json"),
    json<Recorded<"candidates">>(directory, "candidates.json"),
    json<Recorded<"tickets">>(directory, "tickets.json"),
    json<Belief[]>(directory, "beliefs.json"),
    json<Recorded<"judgments">>(directory, "judgments.json"),
    json<Recorded<"origins">>(directory, "origins.json"),
    json<Recorded<"usage">>(directory, "usage.json"),
  ])
  const byRef = new Map(beliefs.map(belief => [`${belief.id}@${belief.revision}`, belief]))
  const answers = new Set(
    beliefs.filter(({ kind, basis }) => kind === "asserted" && basis.source_refs.some(({ source_id }) => isAnswer(origins[source_id]))).map(({ id }) => id),
  )
  const isFromAnswer = (ref: string) => answers.has(ref.split("@")[0]!)

  // The captured lines on which records rest, through every inference between them, and those that are cited themselves.
  function leavesOf(refs: string[], cited: SourceRef[]): Leaf[] {
    const leaves = new Map<string, Leaf>()
    const seen = new Set<string>()
    const add = ({ source_id, locator }: SourceRef) => {
      const [first, last] = [...(locator ?? "").matchAll(/L(\d+)/g)].map(([, line]) => Number(line))
      for (let line = first ?? null; ; line! += 1) {
        leaves.set(`${source_id} ${line}`, { location: origins[source_id] ?? source_id, line })
        if (line === null || line >= (last ?? line)) break
      }
    }
    const named = (sources: SourceRef[]) => sources.filter(({ locator }) => locator !== undefined)
    const follow = (ref: string) => {
      const belief = byRef.get(ref)
      if (!belief || seen.has(ref)) return
      seen.add(ref)
      // An inference can name whole Sources next to its premises, and these do not say which lines it used.
      const isInferred = belief.kind === "inferred"
      if (isInferred) belief.basis.premise_refs.forEach(({ belief_id, revision }) => follow(`${belief_id}@${revision}`))
      ;(isInferred ? named(belief.basis.source_refs) : belief.basis.source_refs).forEach(add)
    }
    refs.forEach(follow)
    named(cited).forEach(add)
    return [...leaves.values()]
  }

  const ticketOf = new Map(tickets.map(({ ticket }) => [ticket.id, ticket]))
  const idOf = (index: number) => `${name}-${String(index + 1).padStart(2, "0")}`
  const idOfTicket = new Map(candidates.flatMap(({ ticketId }, index) => (ticketId ? [[ticketId, idOf(index)]] : [])))
  return {
    name,
    build: run.revision,
    seconds: run.seconds,
    judged: judgments.reduce<Record<string, number>>((counts, { role, status, assessment, outputs }) => {
      const key = `${role} ${assessment ?? status}${outputs.length > 0 ? " with outputs" : ""}`
      return { ...counts, [key]: (counts[key] ?? 0) + 1 }
    }, {}),
    // The human answer in judgments of something else, named by its own ID, and the questions that cite it.
    answer: {
      beliefs: answers.size,
      judgmentsThatAdoptIt: judgments.filter(
        ({ seed, premises, outputs }) => !isFromAnswer(seed) && [...premises, ...outputs.flatMap(output => output.premises)].some(isFromAnswer),
      ).length,
      questionsThatCiteIt: candidates.flatMap(({ premises }, index) => (premises.some(({ ref }) => isFromAnswer(ref)) ? [idOf(index)] : [])),
    },
    ticketsWithBrokenEvidence: tickets.filter(({ evidence }) => evidence.broken.length > 0).map(({ ticket }) => idOfTicket.get(ticket.id) ?? ticket.id),
    usage: Object.entries(usage).flatMap(([role, entries]) =>
      entries.map(({ model, purpose, calls, failed, tokens }) => ({ role, model, purpose, calls, failed, tokens })),
    ),
    rows: candidates.map((candidate, index) => {
      const { proposer, question, reason, premises, sources, delivery, state, ticketId, reviews } = candidate
      const last = reviews.at(-1)
      const ticket = ticketId ? ticketOf.get(ticketId) : undefined
      return {
        id: idOf(index),
        proposer,
        question,
        reason,
        premises: premises.map(({ claim }) => claim),
        delivery,
        state,
        reviewReason: last?.reason ?? null,
        repeats: last?.repeats ? (idOfTicket.get(last.repeats) ?? last.repeats) : null,
        comparison: last?.compared ?? null,
        // What the proposing judgment bound itself, and what the approval stands on.
        proposed: leavesOf(premises.map(({ ref }) => ref), sources),
        approved: ticket ? leavesOf([...ticket.basis.premise_refs.map(({ belief_id, revision }) => `${belief_id}@${revision}`)], ticket.basis.source_refs) : null,
        // The captures that the approval names without any line of them.
        approvedWithoutLines: ticket ? wholeOnly(ticket.basis, ref => byRef.get(ref)?.basis).map(id => origins[id] ?? id) : null,
      }
    }),
  }
}

async function add([name, directory]: string[]) {
  if (!name || !directory) throw new Error("add <name> <dir>")
  await mkdir(RUNS, { recursive: true })
  await Bun.write(join(RUNS, `${name}.json`), `${JSON.stringify(await read(name, directory), null, 1)}\n`)
}

async function blind([file, ...names]: string[]) {
  if (!file || names.length === 0) throw new Error("blind <file> <name> [...]")
  const runs = await Promise.all(names.map(name => json<Added>(RUNS, `${name}.json`)))
  const questions = runs.flatMap(({ rows }) => rows.map(({ id, question, reason, premises }) => ({ id, question, reason, premises })))
  const shuffled = questions.map(question => ({ question, at: Math.random() })).sort((a, b) => a.at - b.at)
  const hidden = shuffled.map(({ question: { id, ...shown } }, index) => ({ key: `Q${String(index + 1).padStart(2, "0")}`, id, ...shown }))
  await Bun.write(file, `${JSON.stringify(hidden.map(({ id, ...shown }) => shown), null, 1)}\n`)
  await Bun.write(`${file}.key`, `${JSON.stringify(Object.fromEntries(hidden.map(({ key, id }) => [key, id])), null, 1)}\n`)
}

const sum = (numbers: number[]) => numbers.reduce((total, number) => total + number, 0)

async function report([readings, ...names]: string[]) {
  if (!readings || names.length === 0) throw new Error("count <readings> <name> [...]")
  const read = await json<Record<string, Reading>>(readings)
  const readingOf = (id: string) => {
    const reading = read[id]
    if (!reading || reading.matters.length === 0) throw new Error(`${id} has no reading`)
    return reading
  }
  const columns = await Promise.all(
    names.map(async name => {
      const { rows, usage, answer, seconds, judged, build, ticketsWithBrokenEvidence } = await json<Added>(RUNS, `${name}.json`)
      const { relations, ...counted } = count(rows, readingOf)
      const related = Map.groupBy(relations.keys(), id => relations.get(id)!)
      const sides = rows.filter(({ state }) => state === "published").map(({ id, proposed, approved }) => ({
        id,
        proposed: citesBothSides(readingOf(id), proposed),
        approved: citesBothSides(readingOf(id), approved ?? []),
      }))
      const missing = (at: "proposed" | "approved") => sides.filter(side => side[at] === false).map(({ id }) => id)
      const models = Object.groupBy(usage, ({ model }) => model)
      return {
        name,
        build,
        seconds,
        ...counted,
        relations: Object.fromEntries([...related].map(([relation, ids]) => [relation, [...ids]])),
        // Of the Tickets about one of the four findings: which of them miss a side, at the proposal and at the approval.
        evidence: { checked: sides.filter(({ proposed }) => proposed !== null).length, proposalMissesASide: missing("proposed"), approvalMissesASide: missing("approved") },
        // Of all Tickets. Null for a run that was added before this was counted.
        ticketsWithACaptureWithoutLines: rows.every(({ approvedWithoutLines }) => approvedWithoutLines !== undefined)
          ? rows.flatMap(({ id, approvedWithoutLines }) => (approvedWithoutLines?.length ? [`${id}: ${approvedWithoutLines.join(", ")}`] : []))
          : null,
        ticketsWithBrokenEvidence,
        answer,
        judged,
        usage: Object.fromEntries(
          Object.entries(models).map(([model, entries = []]) => [
            model,
            {
              calls: sum(entries.map(({ calls }) => calls)),
              failed: sum(entries.map(({ failed }) => failed)),
              tokens: sum(entries.map(({ tokens }) => tokens.totalTokens.known)),
              cachedInput: sum(entries.map(({ tokens }) => tokens.cachedInputTokens.known)),
              input: sum(entries.map(({ tokens }) => tokens.inputTokens.known)),
              output: sum(entries.map(({ tokens }) => tokens.outputTokens.known)),
              callsWithUnknownTokens: sum(entries.map(({ tokens }) => tokens.totalTokens.unknownCalls)),
            },
          ]),
        ),
      }
    }),
  )
  console.log(JSON.stringify(columns, null, 1))
}

const [command = "", ...rest] = process.argv.slice(2)
const COMMANDS: Record<string, (rest: string[]) => Promise<void>> = { add, blind, count: report }
if (!COMMANDS[command]) throw new Error(`Commands: ${Object.keys(COMMANDS).join(", ")}`)
await COMMANDS[command](rest)
