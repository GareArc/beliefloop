import {
  ActorKind,
  type BeliefDraft,
  beliefKey,
  type BeliefRef,
  type CapabilityDescriptor,
  type CognitiveRead,
  type GenerationRequest,
  type LifecycleManager,
  type ModelGateway,
  type ModelMessage,
  MutationStatus,
  MutationType,
  type RunBudget,
  type TraceEvent,
  TraceEventName,
} from "../contracts"
import { createInvestigator } from "../src/modules/investigation"
import { as, draft, prepared } from "./contract/examples"
import { SimulatedCore } from "./doubles/cognitive-core"
import { SimulatedRead } from "./doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution } from "./doubles/execution"
import { ScriptedModel, type ScriptedStep } from "./doubles/model"

// Admits one capture with one Observed Belief per given line, as a Provider would. The Belief cites its line. The
// simulated search matches words, so fixtures relate only through the words of their claims.
export async function admitLines(core: LifecycleManager, id: string, lines: (Partial<BeliefDraft> & { claim: string })[]): Promise<BeliefRef[]> {
  const capture = prepared(`S-${id}`, lines.map(({ claim }) => `${claim}\n`).join(""))
  const result = await core.commit(
    {
      operation_id: `op-${id}`,
      ...as(ActorKind.Provider),
      causes: [],
      sources: [capture],
      mutations: lines.map((fields, index) => ({
        type: MutationType.Create,
        draft: draft({
          subject: id,
          aspect: id,
          scope: `fixture-${id}`,
          basis: { source_refs: [{ source_id: capture.source.id, locator: `L${index + 1}` }], premise_refs: [], reason: "The line states it" },
          ...fields,
        }),
      })),
    },
    as(ActorKind.Provider),
  )
  if (result.status !== MutationStatus.Committed) throw new Error(`${id} was ${result.status}: ${JSON.stringify(result)}`)
  return result.commit.changes.map(({ after }) => after)
}

const texts = (messages: ModelMessage[]) => messages.map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content)))

// Every record that the model was shown, from the one-line records of a prompt and from tool results.
export function recordsIn(messages: ModelMessage[]): Record<string, any>[] {
  const lines = texts(messages).flatMap(text => text.split("\n")).filter(line => line.startsWith("{"))
  return lines.flatMap(line => {
    const value = JSON.parse(line)
    return "key" in value ? [value] : [...(value.records ?? []), ...(value.fragment ? [value.fragment] : [])]
  })
}

// The key under which the model was shown the Belief or fragment with this text.
export function keyOf(messages: ModelMessage[], text: string): string {
  const found = recordsIn(messages).find(({ claim, text: lines }) => (claim ?? lines).includes(text))
  if (!found) throw new Error(`The model was never shown "${text}"`)
  return found.key
}

// SIMULATED answers. A test writes them; none of this is cognition.
export const seedAnswer = (seed: string, overrides: object = {}) => ({
  seed,
  comparison: "nothing_comparable",
  rationale: "Nothing that was opened bears on it",
  evidence: [],
  unknown: null,
  inferences: [],
  questions: [],
  set_aside: [],
  ...overrides,
})
export const inference = (evidence: string[], overrides: object = {}) => ({
  subject: "Exports",
  aspect: "Retention",
  claim: "Exports outlive the documented period",
  scope: "The nightly export job. Other jobs are unknown.",
  confidence: "medium",
  evidence,
  reason: "The job keeps files longer than the rule says",
  ask: null,
  ...overrides,
})
export const ask = (overrides: object = {}) => ({ question: "Is the longer period intended?", reason: "The rule names a shorter one", delivery: "board", ...overrides })
export const plan = (...seeds: { seed: string; questions?: string[]; queries?: string[] }[]): ScriptedStep => ({
  output: { seeds: seeds.map(entry => ({ questions: [], queries: [], ...entry })) },
})
export const answers = (...results: unknown[]): ScriptedStep => ({ output: { results } })
export const answering = (results: (messages: ModelMessage[]) => unknown[]): ScriptedStep => ({ output: (messages: ModelMessage[]) => ({ results: results(messages) }) })
export const calling = (...calls: [name: string, input: object][]): ScriptedStep => ({
  toolCalls: calls.map(([name, input], index) => ({ id: `call-${name}-${index}-${crypto.randomUUID()}`, name, input: input as any })),
})

export type Capability = CapabilityDescriptor & { invoke: CognitiveRead["invoke"] }
type Options = {
  budget?: Partial<RunBudget>
  capabilities?: Capability[]
  read?: (read: CognitiveRead) => CognitiveRead
  now?: () => number
  signal?: AbortSignal
}

// The real Investigator over simulated reads, a simulated trace and a scripted model that keeps what it was asked.
export function investigationHarness(core = new SimulatedCore()) {
  const simulated = new SimulatedRead(core)
  const trace = new SimulatedTrace()
  let task = 0

  async function investigate(seeds: BeliefRef[], steps: ScriptedStep[] | ModelGateway, options: Options = {}) {
    const { budget, capabilities = [], read = (own: CognitiveRead) => own, now, signal } = options
    const own: CognitiveRead = {
      search: query => simulated.search(query),
      get: ref => simulated.get(ref),
      readSource: (ref, limits) => simulated.readSource(ref, limits),
      listCapabilities: async () => capabilities.map(({ invoke: _, ...descriptor }) => descriptor),
      invoke: (name, input, scope) =>
        capabilities.find(capability => capability.name === name)?.invoke(name, input, scope) ?? simulated.invoke(name),
    }
    const requests: GenerationRequest<unknown>[] = []
    const model = Array.isArray(steps) ? new ScriptedModel(steps) : steps
    const gateway: ModelGateway = {
      generate(request, context) {
        requests.push(structuredClone({ ...request, output: undefined }) as unknown as GenerationRequest<unknown>)
        return model.generate(request, context)
      },
    }
    const taskId = `task-${++task}`
    const context = simulatedExecution({ taskId, ...as(ActorKind.Investigator), trace, budget: { maxTokens: 1_000_000, ...budget }, signal })
    const unit = { seeds, minWatermark: 0 }
    const work = createInvestigator({ read: read(own), gateway, now }).investigate(unit, context)
    const events = () => trace.eventsOf(context.runId)
    const record = await work.catch(error => Promise.reject(Object.assign(error, { requests, events: events() })))
    return { record, results: record.results, requests, context, events: events(), calls: callsIn(events()) }
  }
  return { core, simulated, trace, investigate }
}

export type RecordedCall = { operation: string; input: any; output: any; failure: any }

// The calls of a run in the order they started.
export function callsIn(events: TraceEvent[]): RecordedCall[] {
  const calls = new Map<string, RecordedCall>()
  for (const { name, data } of events as { name: string; data: any }[]) {
    if (name === TraceEventName.CallStarted) calls.set(data.callId, { operation: data.operation, input: data.input, output: undefined, failure: null })
    if (name === TraceEventName.CallEnded) Object.assign(calls.get(data.callId)!, { output: data.output, failure: data.failure })
  }
  return [...calls.values()]
}

export const refs = (list: BeliefRef[]) => list.map(beliefKey)
