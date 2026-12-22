// Reconstructs what one recorded investigation observably did about one chain of evidence. It reads only recorded actions
// (requests, tool calls, results, the Judgment) and never the reasoning of a model. What a request held is checked in the
// recorded request itself, so "visible" is not inferred from "opened".
import type { TraceEvent } from "../../contracts"
import { CorpusIndex, type FrozenCorpus, type RunRecord } from "../../evals/investigator/evaluation"

export type Chain = { focal: string; link: string; rule: string; context: string[]; hop: RegExp }

type Data = Record<string, any>
type Call = { operation: string; input: Data; output: any; failure: any; model: Data | null; from: number; to: number; at: string }

function callsOf(events: TraceEvent[]): Call[] {
  const open = new Map<string, Call>()
  const calls: Call[] = []
  for (const { name, sequence, data, timestamp } of events as (TraceEvent & { data: Data })[]) {
    if (name === "call.started") {
      const call = { operation: data.operation, input: data.input, output: null, failure: null, model: data.model ?? null, from: sequence, to: Infinity, at: timestamp }
      open.set(data.callId, call)
      calls.push(call)
    } else if (name === "call.ended") {
      const call = open.get(data.callId)
      if (call) Object.assign(call, { output: data.output, failure: data.failure, to: sequence, model: { ...call.model, usage: data.model?.usage ?? null } })
    }
  }
  return calls
}

const quoted = (text: string) => JSON.stringify(text).slice(1, -1)

export function reconstruct(record: RunRecord, corpus: FrozenCorpus, chain: Chain) {
  const index = new CorpusIndex(corpus, record.refs)
  const unit = record.units.find(({ seeds }) => seeds.includes(chain.focal))
  if (!unit) return null
  const nameOf = (ref: any) => index.nameOf(ref)
  const calls = callsOf(unit.events)
  const start = Date.parse(calls[0]!.at)
  const seedKeys: Record<string, string> = Object.fromEntries(unit.seeds.map((name, at) => [`S${at + 1}`, name]))
  const focal = Object.keys(seedKeys).find(key => seedKeys[key] === chain.focal)!
  const watched = [chain.link, chain.rule, ...chain.context]
  const lineOf = (name: string) => {
    const [cited] = (index.head(name) as any).evidence ?? []
    return cited?.cited?.trim() as string | undefined
  }

  // What each model request held: the text of the Belief, or the source line behind it.
  const generations = calls.filter(({ operation }) => operation === "model.generate")
  const requests = generations.map((call, at) => {
    const text = JSON.stringify(call.input.messages)
    const holds = (part: string | undefined) => part !== undefined && [quoted(part), quoted(quoted(part))].some(form => text.includes(form))
    const visible = Object.fromEntries(watched.map(name => [name, holds(index.head(name).claim) ? "belief" : holds(lineOf(name)) ? "source" : null]))
    const isPlan = call.model?.purpose === "planning"
    return { number: at + 1, purpose: call.model?.purpose, visible, isPlan, from: call.from, to: call.to }
  })
  const firstSeen = (name: string) => requests.find(({ isPlan, visible }) => !isPlan && visible[name])?.number ?? null

  const steps = calls
    .filter(({ operation }) => operation === "investigation.retrieve")
    .map(step => {
      const inside = calls.filter(({ from, to }) => from > step.from && to < step.to)
      const reads = inside.filter(({ operation }) => ["read.search", "read.invoke"].includes(operation))
      const { origin, round, tool, seeds, input } = step.input
      return {
        from: step.from,
        ms: Date.parse(step.at) - start,
        origin, round, tool, seeds, input,
        status: step.output?.status ?? "no result",
        problem: step.output?.problem ?? null,
        gained: step.output?.gained ?? null,
        searches: reads.map(({ operation, input, output, failure }) => {
          const hits: string[] = (output?.hits ?? []).map(nameOf)
          return {
            text: operation === "read.search" ? input.text : (input.input?.text ?? JSON.stringify(input.input)),
            via: operation === "read.search" ? "search" : input.capability,
            hits,
            ranks: Object.fromEntries(watched.map(name => [name, hits.indexOf(name) + 1 || null])),
            channels: channelRanks(output?.native_context ?? output?.contributions?.[0]?.native_context, watched, nameOf),
            failure: failure?.code ?? null,
          }
        }),
        read: inside.filter(({ operation, output }) => operation === "read.get" && output?.status !== "not_found").map(({ input }) => nameOf(input)),
        sources: inside.filter(({ operation }) => operation === "read.source").map(({ input }) => `${index.fixtureOf(input.ref.source_id) ?? input.ref.source_id} ${input.ref.locator ?? "whole"}`),
        // The number of the model answer that asked for it.
        after: origin === "agent" ? (requests.filter(({ to }) => to < step.from).at(-1)?.number ?? null) : null,
      }
    })

  const opened = (name: string, forFocal: boolean) =>
    steps.find(({ seeds, read }) => read.includes(name) && (!forFocal || seeds.includes(focal))) ?? null
  const retrieved = (name: string, forFocal: boolean) =>
    steps.find(({ seeds, searches }) => searches.some(({ hits }) => hits.includes(name)) && (!forFocal || seeds.includes(focal))) ?? null
  const how = (step: (typeof steps)[number] | null) =>
    step && { by: step.origin === "agent" ? (step.tool === "get" ? "asked by key" : "opened by code after a call of the model") : `opened by code (${step.origin} search)`, round: step.round, seeds: step.seeds.map((key: string) => seedKeys[key]) }

  const plan = calls.find(({ operation }) => operation === "investigation.plan")?.output ?? null
  const planned = (plan?.accepted ?? []).find(({ seed }: Data) => seed === focal) ?? null
  const outcome = calls.find(({ operation }) => operation === "investigation.outcome")
  const own = (outcome?.output?.seeds ?? []).find(({ key }: Data) => key === focal)
  const judged = (unit.events.find(({ name }) => name === "judgment.recorded")?.data as Data)?.results ?? []
  const focalResult = judged[unit.seeds.indexOf(chain.focal)]
  // Everything the model proposed for the focal Seed, before validation.
  const proposals = generations.flatMap(({ output }, at) => {
    try {
      const entry = JSON.parse(output?.content ?? "").results?.find(({ seed }: Data) => seed === focal)
      return entry ? [{ call: at + 1, entry: JSON.parse(index.rename(JSON.stringify(entry))) }] : []
    } catch {
      return []
    }
  })

  const seen = firstSeen(chain.link)
  const followed = seen === null ? [] : steps.filter(({ after }) => after !== null && after >= seen)
  const isHop = (step: (typeof steps)[number]) => chain.hop.test(JSON.stringify(step.input))
  const usage = generations.map(({ model }) => model?.usage).filter(Boolean) as Data[]
  const sum = (field: string) => usage.reduce((total, each) => total + (each[field] ?? 0), 0)
  return {
    run: { runId: unit.events[0]?.runId, taskId: unit.taskId, scenario: record.scenario, repeat: record.repeat + 1, limits: record.limits, mode: record.mode, configuration: record.configuration },
    seeds: seedKeys,
    focal,
    projections: calls.find(({ operation }) => operation === "projection.wait")?.output ?? null,
    tools: ((calls.find(({ operation }) => operation === "investigation.plan")?.input.tools ?? []) as Data[]).map(({ tool }) => tool),
    initial: steps.find(({ origin, seeds }) => origin === "initial" && seeds.includes(focal)) ?? null,
    plan: planned && { questions: planned.questions, queries: planned.queries },
    planOfOthers: (plan?.accepted ?? []).filter(({ seed }: Data) => seed !== focal).map(({ seed, ...rest }: Data) => ({ seed: seedKeys[seed], ...rest })),
    planIssues: plan && { ignored: plan.ignored, fallback: plan.fallback.map((key: string) => seedKeys[key]), skipped: plan.skipped },
    steps,
    requests: requests.map(({ number, purpose, visible }) => ({ number, purpose, visible })),
    stages: Object.fromEntries(
      watched.map(name => [
        name,
        {
          retrieved: retrieved(name, false) !== null,
          retrievedForFocal: retrieved(name, true) !== null,
          opened: how(opened(name, false)),
          openedForFocal: how(opened(name, true)),
          firstVisible: firstSeen(name),
        },
      ]),
    ),
    roundsAfterLink: followed.length === 0 ? 0 : new Set(followed.map(({ round }) => round)).size,
    actionsAfterLink: followed.map(step => ({ round: step.round, tool: step.tool, seeds: step.seeds, input: step.input, hop: isHop(step) })),
    hopQueries: steps.filter(isHop).map(({ origin, round, input, tool }) => ({ origin, round, tool, input })),
    proposals,
    outcome: outcome && {
      termination: outcome.input.termination, limit: outcome.input.limit, rounds: outcome.input.rounds,
      repaired: outcome.input.repaired, remaining: outcome.input.remaining, limitations: outcome.input.limitations,
      status: own?.status, comparison: own?.comparison, rationale: own && index.rename(own.rationale ?? ""), dropped: own?.dropped,
      evidence: (own?.evidence ?? []).map(({ key, belief, source, use, why }: Data) => ({ name: belief ? nameOf(belief) : `${index.fixtureOf(source.source_id)} ${source.locator ?? "whole"}`, key, use, why })),
    },
    judged: focalResult && JSON.parse(index.rename(JSON.stringify(focalResult))),
    reviewsOfUnit: judged.flatMap(({ outputs }: Data, at: number) => (outputs ?? []).filter(({ type }: Data) => type === "review").map(({ intent }: Data) => ({ seed: unit.seeds[at], question: intent.question, delivery: intent.delivery }))),
    published: unit.reviews.length,
    usage: { calls: usage.length, input: sum("inputTokens"), cached: sum("cachedInputTokens"), output: sum("outputTokens"), reasoning: sum("reasoningTokens"), total: sum("totalTokens"), ms: unit.ms },
    error: unit.error,
  }
}
export type Reconstruction = NonNullable<ReturnType<typeof reconstruct>>

function channelRanks(native: any, watched: string[], nameOf: (ref: any) => string) {
  if (!native?.fused) return null
  const toRef = (key: string) => ({ belief_id: key.split("@")[0]!, revision: Number(key.split("@")[1]) })
  return Object.fromEntries(
    watched.map(name => {
      const at = (hits: any[] | undefined) => hits?.find(({ ref }) => nameOf(toRef(ref)) === name)?.rank ?? null
      const { lexical, semantic, neighbors } = native.channels
      return [name, { lexical: at(lexical?.hits), semantic: at(semantic?.hits), neighbors: at(neighbors?.hits) }]
    }),
  )
}
