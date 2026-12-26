import { z } from "zod"
import {
  type BeliefRef,
  type ExecutionContext,
  isAnswered,
  JsonValue,
  OperationError,
  OperationErrorCode,
  type ProjectionReadResult,
  ProjectionStatus,
  SearchQuery,
  type SearchQueryInput,
  type SourceRef,
  type ToolCall,
  type TracedCognitiveRead,
  type TraceRef,
} from "../../../contracts"
import { systemClock, within } from "../../shared/clock"
import { tracedCall } from "../trace"
import type { Evidence, Key } from "./evidence"
import { GetInput, GetTopicsInput, ReadSourceInput, SearchTopicsInput, StableTool, type Tool, type Toolbox, TopicTool, withExactReferences } from "./tools"
import type { TopicShelf } from "./topics"

export const RETRIEVE = "investigation.retrieve"

// Candidates that one call opens. The others stay names that the model can open.
const OPENED_PER_CALL = 5
const CALLS_PER_ROUND = 12
const REPAIR_OPENS = 10
const INPUT_CHARS = 4_000
const DETAILS_CHARS = 1_200
const NOTE_CHARS = 300
// A capability that never answers must not take the whole attempt with it.
const CAPABILITY_MS = 20_000

// Who asked: the first search from the Seed's own words, the queries of the plan, a tool call of the model, an answer that
// cites for one Seed what it was shown for another, or the repair, which opens for a Seed what its rejected answer cited.
export type Origin = "initial" | "plan" | "agent" | "answer" | "repair"

type Outcome = {
  status: "ok" | "failed" | "rejected"
  // Whether the model learned something it had not been shown for these Seeds.
  gained: boolean
  hits: BeliefRef[]
  opened: Key[]
  reads: TraceRef[]
  notes: string[]
  problem?: string
}
type Answered = { outcome: Outcome; content: { [key: string]: JsonValue } }

const Call = z.object({ seeds: z.array(z.string()).optional(), input: z.unknown().optional() }).loose()

// "rejected" is a call that the model has to correct, "failed" one that the capability could not answer.
const unanswered = (status: "rejected" | "failed", problem: string): Answered => ({
  outcome: { status, gained: false, hits: [], opened: [], reads: [], notes: [], problem },
  content: { problem },
})
const rejected = (problem: string) => unanswered("rejected", problem)
const clip = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars)} [cut]` : text)

// Takes the best hit of every query, then the second best, so that one noisy query cannot fill the pool.
export function interleave(lists: Key[][]): Key[] {
  const longest = Math.max(0, ...lists.map(list => list.length))
  return [...new Set(Array.from({ length: longest }, (_, rank) => lists.flatMap(list => list[rank] ?? [])).flat())]
}

export type RetrievalPorts = {
  context: ExecutionContext
  reads: TracedCognitiveRead
  evidence: Evidence
  toolbox: Toolbox
  topics: TopicShelf | null
}

// Everything the run reads after its Seeds. Each step is one `investigation.retrieve` in the trace, which says for whom
// and why; the reads inside it are recorded as they happen.
export function createRetrieval({ context, reads, evidence, toolbox, topics }: RetrievalPorts) {
  const { seedKeys } = evidence
  const searched = new Map<Key, TraceRef[]>(seedKeys.map(seed => [seed, []]))
  const missed = new Set<Key>()
  const limitations = new Map<Key, Set<string>>(seedKeys.map(seed => [seed, new Set()]))
  const told = new Set<string>()
  const queries: { seeds: Key[]; text: string }[] = []

  function limit(seeds: Key[], notes: string[]) {
    for (const seed of seeds) for (const note of notes) limitations.get(seed)!.add(note)
  }

  // Limitations repeat with every answer. The model gets each of them once.
  function untold(notes: string[]): string[] {
    const fresh = [...new Set(notes)].filter(note => !told.has(note))
    for (const note of fresh) told.add(note)
    return fresh
  }

  // Opens hits in rank order for these Seeds. One that was shown before costs the model nothing, so only new ones count.
  async function openHits(keys: Key[], seeds: Key[], openLimit: number) {
    const fresh: Key[] = []
    const opened: Key[] = []
    const left: Key[] = []
    const before = new Set(evidence.openedFor(seeds))
    for (const key of keys) {
      if (seeds.length === 1 && key === seeds[0]) continue
      const isShown = evidence.isShown(key)
      if (!isShown && fresh.length >= openLimit) left.push(key)
      else if (await evidence.open(key, seeds)) {
        opened.push(key)
        if (!isShown) fresh.push(key)
      }
    }
    return { fresh, opened, left, gained: opened.some(key => !before.has(key)) }
  }

  const notesOf = (answers: ProjectionReadResult[]) =>
    answers.flatMap(({ projection, status, limitations }) => [
      ...(status === ProjectionStatus.Ready ? [] : [`${projection} is ${status}.`]),
      ...limitations.map(note => clip(note, NOTE_CHARS)),
    ])

  const readsOf = (keys: Key[], seed: Key) => evidence.cite(keys, seed).reads

  async function searchAll(texts: SearchQueryInput[], seeds: Key[], openLimit: number): Promise<Answered> {
    const lists: Key[][] = []
    const hits: BeliefRef[] = []
    const notes: string[] = []
    const traces: TraceRef[] = []
    for (const query of texts) {
      const { result, trace } = await reads.search(query)
      queries.push({ seeds, text: query.text })
      hits.push(...result.hits)
      traces.push(trace)
      notes.push(...notesOf(result.contributions))
      lists.push(result.hits.map(hit => evidence.retrieve(hit, seeds)))
      // An index that cannot answer has no hits, and that is not the same as finding nothing.
      for (const seed of seeds) isAnswered(result) ? searched.get(seed)!.push(trace) : missed.add(seed)
    }
    limit(seeds, notes)
    return present(interleave(lists), hits, seeds, openLimit, notes, traces)
  }

  async function present(keys: Key[], hits: BeliefRef[], seeds: Key[], openLimit: number, notes: string[], traces: TraceRef[]): Promise<Answered> {
    const { fresh, opened, left, gained } = await openHits(keys, seeds, openLimit)
    const news = untold(notes)
    return {
      outcome: { status: "ok", gained, hits, opened, reads: [...traces, ...readsOf(opened, seeds[0]!)], notes },
      content: {
        hits: keys,
        ...(fresh.length > 0 && { records: evidence.show(fresh) }),
        ...(left.length > 0 && { not_opened: left }),
        ...(news.length > 0 && { notes: news }),
      },
    }
  }

  async function get(keys: Key[], seeds: Key[]): Promise<Answered> {
    const before = new Set(evidence.openedFor(seeds))
    const shown = new Set(keys.filter(evidence.isShown))
    const opened: Key[] = []
    const missing: Key[] = []
    for (const key of new Set(keys)) (await evidence.open(key, seeds)) ? opened.push(key) : missing.push(key)
    const problem = missing.length > 0 ? `No recorded Belief for ${missing.join(", ")}` : undefined
    return {
      outcome: {
        status: opened.length > 0 ? "ok" : "rejected",
        gained: opened.some(key => !before.has(key)),
        hits: [],
        opened,
        reads: readsOf(opened, seeds[0]!),
        notes: [],
        problem,
      },
      content: {
        opened,
        // Keys do not carry over to a capability that wants the reference as text, so an exact read spells it out.
        references: Object.fromEntries(opened.map(key => [key, `${evidence.refOf(key)!.belief_id}@${evidence.refOf(key)!.revision}`])),
        records: evidence.show(opened.filter(key => !shown.has(key))),
        ...(problem && { problem }),
      },
    }
  }

  async function readSource(input: z.infer<typeof ReadSourceInput>, seeds: Key[]): Promise<Answered> {
    // "D1 L3-L9" is how a record names its source, so it is accepted in one piece too.
    const [source = "", inline] = input.source.trim().split(/[\s:]+/)
    const lines = input.lines?.trim() || inline
    const reading = await evidence.openSource(source, lines === "whole" ? undefined : lines, seeds)
    if ("problem" in reading) return rejected(reading.problem)
    const { fragment, isNew, note } = reading
    return {
      outcome: { status: "ok", gained: isNew, hits: [], opened: [fragment], reads: readsOf([fragment], seeds[0]!), notes: note ? [note] : [] },
      content: { ...(isNew ? { fragment: evidence.show([fragment])[0]! } : { shown_before: fragment }), ...(note && { note }) },
    }
  }

  // Reads for one Seed a fragment that was shown for another.
  async function readAgain(ref: SourceRef, seed: Key): Promise<Answered> {
    const key = await evidence.openCitation(ref, [seed])
    if (!key) return rejected("This fragment can no longer be shown")
    return { outcome: { status: "ok", gained: false, hits: [], opened: [key], reads: readsOf([key], seed), notes: [] }, content: { shown_before: key } }
  }

  // An optional capability can fail in any way without failing the investigation: the model hears of it and goes on.
  async function invoke({ capability, schema }: Tool & { capability: string }, given: JsonValue, seeds: Key[]): Promise<Answered> {
    const input = withExactReferences(given, schema, evidence)
    const late = new OperationError(OperationErrorCode.Timeout, "It did not answer in time")
    let answer: Awaited<ReturnType<TracedCognitiveRead["invoke"]>>
    try {
      answer = await within(systemClock, CAPABILITY_MS, reads.invoke(capability, input), late)
    } catch (error) {
      context.signal.throwIfAborted()
      const code = error instanceof OperationError ? error.code : "defect"
      // The whole run is given back, and nothing about the capability failed.
      if (code === OperationErrorCode.Paused) throw error
      // The message of an unexpected error can hold anything, so it goes no further.
      const why = error instanceof OperationError ? clip(error.message, NOTE_CHARS) : "It failed unexpectedly"
      limit(seeds, [`${capability} could not answer (${code}).`])
      return unanswered("failed", `This tool could not answer (${code}): ${why}`)
    }
    const { hits, limitations: _, status, projection: __, checkpoint: ___, coverage, ...details } = answer.result
    const notes = notesOf([answer.result])
    limit(seeds, notes)
    const keys = hits.map(hit => evidence.retrieve(hit, seeds))
    const presented = await present(keys, hits, seeds, OPENED_PER_CALL, notes, [answer.trace])
    // What else the projection returned is passed on as text. Only the exact references in it are replaced by keys.
    let text = Object.keys(details).length > 0 ? JSON.stringify(details) : ""
    for (const [index, { belief_id, revision }] of hits.entries()) text = text.replaceAll(`${belief_id}@${revision}`, keys[index]!)
    return {
      outcome: presented.outcome,
      content: { status, coverage: clip(coverage, NOTE_CHARS), ...presented.content, ...(text && { details: clip(text, DETAILS_CHARS) }) },
    }
  }

  // Never a gain: a Topic is no evidence, so rounds that only look for one end the exploration.
  function filed(entries: Awaited<ReturnType<TopicShelf["search"]>>): Answered {
    if (!entries) return unanswered("failed", "The Topics cannot be read now. Ask without one.")
    return { outcome: { status: "ok", gained: false, hits: [], opened: [], reads: [], notes: [] }, content: { topics: entries } }
  }

  async function run(tool: Tool, input: JsonValue, seeds: Key[]): Promise<Answered> {
    const parse = <T>(schema: z.ZodType<T, unknown>) => schema.safeParse(input)
    if (tool.capability !== null) return invoke({ ...tool, capability: tool.capability }, input, seeds)
    if (tool.name === StableTool.Search) {
      const query = parse(SearchQuery)
      return query.success ? searchAll([query.data], seeds, OPENED_PER_CALL) : rejected(z.prettifyError(query.error))
    }
    if (tool.name === StableTool.Get) {
      const wanted = parse(GetInput)
      return wanted.success ? get(wanted.data.keys, seeds) : rejected(z.prettifyError(wanted.error))
    }
    if (topics && tool.name === TopicTool.Search) {
      const query = parse(SearchTopicsInput)
      return query.success ? filed(await topics.search(query.data.text)) : rejected(z.prettifyError(query.error))
    }
    if (topics && tool.name === TopicTool.Get) {
      const wanted = parse(GetTopicsInput)
      return wanted.success ? filed(await topics.get(wanted.data.keys)) : rejected(z.prettifyError(wanted.error))
    }
    const wanted = parse(ReadSourceInput)
    return wanted.success ? readSource(wanted.data, seeds) : rejected(z.prettifyError(wanted.error))
  }

  // Records one step around its reads. `asked` is what was wanted, in the words of whoever asked.
  async function step(asked: { origin: Origin; round: number; tool: string; seeds: Key[] } & Record<string, unknown>, work: () => Promise<Answered>) {
    // What the model is shown for it is in the input of its next call, so the outcome is enough here.
    let content: Answered["content"] = {}
    const { result: outcome } = await tracedCall(context.trace, RETRIEVE, asked, async () => {
      const answered = await work()
      content = answered.content
      return answered.outcome
    })
    return { outcome, content }
  }

  return {
    // Whether any search for this Seed could answer, even with no hits.
    isSearched: (seed: Key) => searched.get(seed)!.length > 0,
    // The searches for this Seed that could answer, and whether any could not.
    searchesFor: (seed: Key): TraceRef[] => searched.get(seed)!,
    missedSearch: (seed: Key) => missed.has(seed),
    limitationsOf: (seed: Key) => [...limitations.get(seed)!],
    queriesFor: (seeds: Key[]) => queries.filter(query => query.seeds.some(seed => seeds.includes(seed))).map(({ text }) => text),

    // Searches for one Seed with several queries at once and opens the best of all of them together.
    search: (origin: Origin, seed: Key, texts: string[], openLimit: number) =>
      step({ origin, round: 0, tool: StableTool.Search, seeds: [seed], input: { queries: texts } }, () =>
        searchAll(texts.map(text => ({ text })), [seed], openLimit),
      ),

    // Opens for a Seed what an answer cited without having read it for that Seed.
    async openCited(origin: Origin, seed: Key, cited: Key[], round: number): Promise<void> {
      const opened = evidence.openedFor([seed])
      const lacking = cited.filter(key => key !== seed && !opened.includes(key)).slice(0, REPAIR_OPENS)
      const keys = lacking.filter(evidence.isKnown)
      if (keys.length > 0) await step({ origin, round, tool: StableTool.Get, seeds: [seed], input: { keys } }, () => get(keys, [seed]))
      for (const key of lacking) {
        const ref = evidence.fragmentOf(key)?.ref
        if (ref) await step({ origin, round, tool: StableTool.ReadSource, seeds: [seed], input: { key } }, () => readAgain(ref, seed))
      }
    },

    // Answers the tool calls of one round. Each gets a result, also one that cannot be served.
    async answer(calls: ToolCall[], round: number): Promise<{ contents: JsonValue[]; gained: boolean }> {
      const contents: JsonValue[] = []
      let gained = false
      for (const [index, call] of calls.entries()) {
        context.signal.throwIfAborted()
        const { seeds: named, input: own, ...rest } = Call.safeParse(call.input).data ?? {}
        const input = JsonValue.parse(own ?? rest)
        const known = [...new Set(named ?? [])].filter(seed => seedKeys.includes(seed))
        const seeds = known.length === 0 && seedKeys.length === 1 ? seedKeys : known
        const tool = toolbox.tools.get(call.name)
        const asked = {
          origin: "agent" as const,
          round,
          tool: call.name,
          ...(tool?.capability && { capability: tool.capability }),
          seeds,
          ignoredSeeds: (named ?? []).filter(seed => !seedKeys.includes(seed)),
          input,
        }
        const { outcome, content } = await step(asked, async () => {
          if (index >= CALLS_PER_ROUND) return rejected(`Only ${CALLS_PER_ROUND} calls are answered at once. Call it again if you still need it.`)
          if (!tool) return rejected("There is no such tool")
          if (seeds.length === 0) return rejected(`Name in "seeds" the Seeds this is for: ${seedKeys.join(", ")}`)
          if (JSON.stringify(input).length > INPUT_CHARS) return rejected(`The input is longer than ${INPUT_CHARS} characters`)
          return run(tool, input, seeds)
        })
        contents.push(content)
        gained ||= outcome.gained
      }
      return { contents, gained }
    },
  }
}
export type Retrieval = ReturnType<typeof createRetrieval>
