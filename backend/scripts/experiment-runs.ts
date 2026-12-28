// What the reasoning experiments need around a run: the money, the recorded exploration and the prepared judgments.
import { appendFile } from "node:fs/promises"
import { z } from "zod"
import { ModelPurpose, TRACE_EVENT_DATA, TraceEventName } from "@beliefloop/contracts"
import { type CorpusIndex, runIdOf, type Expectation, type RunRecord } from "../evals/investigator/evaluation"
import { costOf, PriceList } from "./audit-investigation-units"
import { damage, LocalNote, wordingOf } from "./experiment-assistance"
import type { SentCall, Snapshot, Variant } from "./experiment-variants"
import type { Head } from "./joint-corpus"

// ---- Money

const PEAK_HOURS = [1, 2, 3, 6, 7, 8, 9]
// By the clock of the vendor. Its public holidays, which are off-peak, are not known here, so the ledger never says too little.
export function rateAt(at: Date): "peak" | "off-peak" {
  const isWorkday = at.getUTCDay() >= 1 && at.getUTCDay() <= 5
  return isWorkday && PEAK_HOURS.includes(at.getUTCHours()) ? "peak" : "off-peak"
}
// What a call counts whose usage nobody knows. No call can cost more.
const MOST_PER_CALL = 0.03

// More than any group of the experiments cost off-peak, 2.7 cents. A run that starts sets this much aside, so that the cap stops
// a batch between two runs. A cap that refuses calls inside a run would look like a failure of its arm.
const MOST_PER_RUN = 0.04

export type Ledger = { note(call: SentCall): void; admit(): void; whileRunning<T>(run: () => Promise<T>): Promise<T> }
export async function createLedger(path: string, cap: number): Promise<Ledger> {
  const { models } = PriceList.parse(await Bun.file(new URL("../evals/investigator/prices.json", import.meta.url)).json())
  const price = models["deepseek/deepseek-flash"]!
  const before = (await Bun.file(path).exists()) ? (await Bun.file(path).text()).split("\n").filter(Boolean) : []
  let spent = before.reduce((sum, line) => sum + (JSON.parse(line) as { usd: number }).usd, 0)
  let running = 0
  let writing = Promise.resolve()
  return {
    admit() {
      if (spent >= cap) throw new Error(`The cap of ${cap} USD is reached: ${spent.toFixed(3)} USD are spent`)
    },
    async whileRunning(run) {
      if (spent + (running + 1) * MOST_PER_RUN > cap) throw new Error(`Not started, there is no room under the cap of ${cap} USD: ${spent.toFixed(3)} USD are spent and ${running} runs are open`)
      running += 1
      return run().finally(() => void (running -= 1))
    },
    note(call) {
      // An answer of the vendor that is no success is not billed.
      const cost = call.usage && costOf({ ...call.usage, totalTokens: call.usage.inputTokens + call.usage.outputTokens }, price[rateAt(new Date(call.at))]!)
      const usd = cost ? cost.cachedInput + cost.uncachedInput + cost.output : call.status === 200 ? MOST_PER_CALL : 0
      spent += usd
      writing = writing.then(() => appendFile(path, `${JSON.stringify({ ...call, usd })}\n`))
    },
  }
}

// ---- Recorded exploration

const Said = z.object({ content: z.string().default(""), toolCalls: z.array(z.object({ id: z.string(), name: z.string(), input: z.unknown() })).default([]) })

// The plan and the rounds with tool calls of each unit. Its final answer is left out: that is what a replay asks for again.
export function snapshotsOf(records: RunRecord[], arm: string): Snapshot[] {
  return records.filter(({ comparison }) => comparison?.arm === arm).flatMap(record => {
    if (record.units.length !== 1) return []
    const [unit] = record.units
    const purposes = new Map<string, unknown>()
    let plan: unknown = { seeds: [] }
    const rounds: Snapshot["rounds"] = []
    for (const { name, data } of unit!.events) {
      if (name === TraceEventName.CallStarted) {
        const { callId, model } = TRACE_EVENT_DATA[name].parse(data)
        purposes.set(callId, model?.purpose)
      }
      if (name !== TraceEventName.CallEnded) continue
      const { callId, output, failure } = TRACE_EVENT_DATA[name].parse(data)
      const purpose = purposes.get(callId)
      if (failure || (purpose !== ModelPurpose.Planning && purpose !== ModelPurpose.Judgment)) continue
      const { content, toolCalls } = Said.parse(output)
      if (purpose === ModelPurpose.Planning) plan = JSON.parse(content)
      else if (toolCalls.length > 0) rounds.push(toolCalls)
    }
    return [{ run: runIdOf(record), scenario: record.scenario, seeds: unit!.seeds, plan, rounds }]
  })
}

// ---- Prepared judgments. They name Beliefs of the corpus, and the prompt shows keys, so both are joined by what a record says.

export type Prepared = { notes: LocalNote[]; goldPath: string[][]; nameOf: Map<string, string> }
export function preparedFor(scenario: string, variant: Variant, judgments: Record<string, unknown>, heads: Head[], index: Pick<CorpusIndex, "nameOfLabel">, expectations: Expectation[], seeds: string[]): Prepared {
  const nameOf = new Map(heads.map(head => [wordingOf(head), index.nameOfLabel(head.ref)]))
  const isUsed = variant.notes !== undefined
  if (isUsed && !judgments[scenario]) throw new Error(`There are no prepared judgments for ${scenario}`)
  const given = isUsed ? LocalNote.array().parse(judgments[scenario]) : []
  const labelled = expectations.flatMap(({ evidence }) => evidence.flatMap(({ any }) => any))
  const notes = !variant.notes || variant.notes === "prepared" ? given : damage(variant.notes, given, { labelled, names: [...nameOf.values()], seeds })
  const goldPath = expectations.flatMap(({ focal, association, evidence }) => {
    if (!association) return []
    const steps = evidence.filter(({ role }) => role === "link" || role === "rule").map(({ any }) => any[0]!)
    return [[focal[0]!, ...steps]]
  })
  return { notes, goldPath, nameOf }
}
