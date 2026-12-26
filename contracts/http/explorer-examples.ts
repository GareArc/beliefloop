import type { Belief, BeliefRef } from "../cognition/belief"
import type { Source, SourceRef } from "../cognition/source"
import { EntityKind, entityKey, NOT_SHOWN } from "./entity"
import type { BeliefSummary, CitedSource, JudgmentSummary, ModelUsageView, TicketTrace } from "./evidence"
import type { Examples, NamedExamples } from "./examples"
import { type EXPLORER_OPERATIONS, GapReason, GraphEdgeType, type GraphLink, type GraphNode, linksOf, type Provenance, toGraph } from "./explorer"
import type { FindingSummary } from "./workspace"

type Names = keyof typeof EXPLORER_OPERATIONS
type Story = {
  at(minute: number): string
  belief(id: string, minute: number, fields: Omit<Belief, "id" | "revision" | "recorded_at" | "state" | "confidence">): Belief
  rule: Belief
  observed: Belief
  inferred: Belief
  answer: Belief
  sources: { rule: Source; pull: Source; answer: Source }
  summaryOf(belief: Belief): BeliefSummary
  citedSource(source: Source, locator: string): CitedSource
  open: FindingSummary
  resolved: FindingSummary
  ordinary: FindingSummary
  judgment: JudgmentSummary
  aligned: JudgmentSummary
  review: TicketTrace["review"]
}

export function explorerExamples({ at, belief, rule, observed, inferred, answer, sources, summaryOf, citedSource, open, resolved, ordinary, judgment, aligned, review }: Story) {
  const refOf = ({ id, revision }: Belief): BeliefRef => ({ belief_id: id, revision })
  const beliefRef = (record: Belief) => ({ kind: EntityKind.Belief, belief: refOf(record) })
  const sourceRef = (source: SourceRef) => ({ kind: EntityKind.Source, source })
  const ticketRef = ({ id }: FindingSummary) => ({ kind: EntityKind.Ticket, ticketId: id })
  const judgmentRef = ({ operationId }: JudgmentSummary) => ({ kind: EntityKind.Judgment, operationId })

  // `summary` tells the present state if it differs from that of the revision.
  const beliefNode = (record: Belief, summary = summaryOf(record)): GraphNode => ({ id: entityKey(beliefRef(record)), kind: "belief", ref: refOf(record), belief: summary })
  const sourceNode = (source: Source): GraphNode => ({ id: entityKey(sourceRef({ source_id: source.id })), kind: "source", displayId: citedSource(source, "L1").displayId, source })
  const ticketNode = (finding: FindingSummary): GraphNode => ({ id: entityKey(ticketRef(finding)), kind: "ticket", finding })
  const judgmentNode = (record: JudgmentSummary): GraphNode => ({ id: entityKey(judgmentRef(record)), kind: "judgment", judgment: record })

  const conflicting = "Both records are current, and they name different limits."
  const asks = (finding: FindingSummary, target: Belief, adopted: Belief[], reason: string): GraphLink[] => [
    { type: GraphEdgeType.AsksAbout, from: ticketRef(finding), to: beliefRef(target), reason },
    ...adopted.map(record => ({ type: GraphEdgeType.Adopts, from: ticketRef(finding), to: beliefRef(record), reason })),
  ]
  const asked = asks(open, inferred, [rule, observed], conflicting)
  const story = [inferred, rule, observed]

  const root = entityKey(beliefRef(inferred))
  const limits = { direction: "both" as const, depth: 3, nodeLimit: 100 }

  // Two inferences share the rule, and one of them also rests on a Belief that was retired since. A third one rests on both.
  const guessed = belief("belief-desktop", 4, {
    subject: "Desktop client",
    aspect: "Upload limit",
    claim: "The desktop client sends files of any size.",
    scope: "Desktop client",
    kind: "asserted",
    basis: { source_refs: [{ source_id: sources.rule.id, locator: "L1" }], premise_refs: [], reason: "The title names no exception." },
  })
  const guessedNow = { ...summaryOf(guessed), ref: { belief_id: guessed.id, revision: 2 }, state: "retired" as const, recordedAt: at(22) }
  const desktop = belief("belief-desktop-fits", 15, {
    subject: "Desktop client",
    aspect: "Upload limit",
    claim: "The desktop client keeps to the upload rule.",
    scope: "Desktop client",
    kind: "inferred",
    basis: { source_refs: [], premise_refs: [refOf(rule), refOf(guessed)], reason: "It refuses nothing that the rule allows." },
  })
  const differ = belief("belief-clients-differ", 16, {
    subject: "Upload size",
    aspect: "Limit per client",
    claim: "Web and desktop users get different upload limits under the same rule.",
    scope: "Web and desktop client",
    kind: "inferred",
    basis: { source_refs: [], premise_refs: [refOf(inferred), refOf(desktop)], reason: "One client is stricter than the rule, and the other one is not." },
  })
  const branches = [differ, inferred, desktop, rule, observed, guessed]
  const branchNodes = [...branches.map(record => (record === guessed ? beliefNode(record, guessedNow) : beliefNode(record))), sourceNode(sources.rule), sourceNode(sources.pull)]
  const branchLinks = branches.flatMap(linksOf)

  // A guess that a later look at the same source proved wrong. The fixture server has it too.
  const guess = belief("belief-guess", 12, {
    subject: inferred.subject,
    aspect: inferred.aspect,
    claim: "The gateway may enforce no limit of its own.",
    scope: inferred.scope,
    kind: "inferred",
    basis: { source_refs: [{ source_id: sources.pull.id, locator: "L5-L6" }], premise_refs: [], reason: "The first lines name no limit." },
  })
  const retiredGuess = { ...summaryOf(guess), ref: { belief_id: guess.id, revision: 2 }, state: "retired" as const, confidence: "low" as const, recordedAt: at(20), origins: [sources.pull.origin.location] }
  const retirement = { retired: retiredGuess, reason: "The same pull request sets a limit further down.", retiredAt: at(20), origin: { operationId: "dream-1", actor: { kind: "dream" as const, id: "dream" }, at: at(20), ticketId: null } }

  // One attempt that Provider made with the diff of pull request 412.
  const counted = (known: number) => ({ known, unknownCalls: 0 })
  const interpretation: ModelUsageView = { model: "deepseek/deepseek-flash", purpose: "judgment", calls: 1, failed: 0, inputTokens: counted(2140), cachedInputTokens: counted(1024), outputTokens: counted(310), totalTokens: counted(2450) }
  const attempt = { runId: "run-3", actor: { kind: "provider" as const, id: "provider" }, startedAt: at(10), endedAt: at(11), status: "completed" as const, failure: null, usage: [interpretation] }
  const nothingYet = { direct: { beliefs: [], tickets: [] }, downstream: { beliefs: [], tickets: [], unlisted: 0, isComplete: true }, missing: [], notShown: NOT_SHOWN }
  const { ref: _, ...pullCapture } = citedSource(sources.pull, "L1")
  const provenance: Provenance = {
    record: { repository: "acme/gateway", number: 412 },
    processing: { state: "admitted", attempts: 1, failure: null, settledAt: at(11) },
    operationId: "pull-acme-gateway-412",
    attempts: [attempt],
    capture: { ref: { source_id: sources.pull.id }, ...pullCapture },
    direct: { beliefs: [{ ref: refOf(observed), belief: summaryOf(observed), citations: observed.basis.source_refs, isAdmitted: true }], tickets: [{ finding: open, via: [refOf(observed)] }] },
    downstream: { beliefs: [{ belief: summaryOf(inferred), distance: 1, via: [refOf(observed)] }], tickets: [], unlisted: 0, isComplete: true },
    usage: [interpretation],
    missing: [],
    notShown: NOT_SHOWN,
  }

  const examples: Pick<Examples, Names> = {
    getBeliefGraph: {
      params: { beliefKey: "belief-gap@1" },
      query: {},
      response: {
        root,
        ...limits,
        graph: toGraph(
          [...story.map(record => beliefNode(record)), sourceNode(sources.rule), sourceNode(sources.pull), ticketNode(open), ticketNode(ordinary)],
          [...story.flatMap(linksOf), ...asked, ...asks(ordinary, rule, [rule], "The rule promises 50 MB, and no record says that the scanner was ever tried with that size.")],
        ),
      },
    },
    getBeliefReplacements: {
      params: { beliefKey: "belief-gateway@1" },
      response: { ref: refOf(observed), current: summaryOf(observed), steps: [{ ...retirement, replacedBy: { ref: refOf(observed), belief: summaryOf(observed) } }], missing: [] },
    },
    getBeliefImpact: {
      params: { beliefKey: "belief-rule@1" },
      query: {},
      response: {
        ref: refOf(rule),
        counts: { beliefs: { active: 1, retired: 0 }, tickets: { open: 2, resolved: 0 }, sources: 1 },
        beliefs: [{ belief: summaryOf(inferred), distance: 1, via: [refOf(rule)] }],
        tickets: [{ finding: open, via: [refOf(inferred), refOf(rule)] }, { finding: ordinary, via: [refOf(rule)] }],
        sources: [citedSource(sources.pull, "L8-L9")],
        unlisted: 0,
        isComplete: true,
        notShown: NOT_SHOWN,
      },
    },
    getProvenance: { query: { repository: "acme/gateway", number: "412" }, response: provenance },
    // The same Ticket after its resolution: the answer became a Belief, and a later judgment adopted it.
    getTicketGraph: {
      params: { ticketId: resolved.id },
      response: {
        root: entityKey(ticketRef(resolved)),
        graph: toGraph(
          [ticketNode(resolved), ...[...story, answer].map(record => beliefNode(record)), ...Object.values(sources).map(sourceNode), judgmentNode(judgment), judgmentNode(aligned)],
          [
            { type: GraphEdgeType.AskedBy, from: ticketRef(resolved), to: judgmentRef(judgment) },
            ...asked,
            ...[...story, answer].flatMap(linksOf),
            { type: GraphEdgeType.AnsweredIn, from: beliefRef(answer), to: ticketRef(resolved) },
            { type: GraphEdgeType.Adopts, from: judgmentRef(aligned), to: beliefRef(answer) },
          ],
        ),
        review,
      },
    },
  }

  const named: NamedExamples = {
    getProvenance: {
      responses: {
        empty: {
          summary: "It was read and holds nothing to remember. No capture is stored then, and the reading was still paid for",
          value: {
            ...nothingYet,
            record: { repository: "acme/web", number: 87 },
            processing: { state: "empty", attempts: 1, failure: null, settledAt: at(11) },
            operationId: "pull-acme-web-87",
            attempts: [{ ...attempt, runId: "run-4" }],
            capture: null,
            usage: [interpretation],
          },
        },
        unreachable: {
          summary: "The content could never be fetched, so there is no operation, no run and no capture",
          value: {
            ...nothingYet,
            record: { repository: "acme/web", number: 88 },
            processing: { state: "failed", attempts: 3, failure: { code: "unavailable", message: "GitHub could not be reached or did not answer in time", retryable: true }, settledAt: at(12) },
            operationId: null,
            attempts: [],
            capture: null,
            usage: [],
          },
        },
      },
    },
    getBeliefGraph: {
      responses: {
        sharedAncestor: {
          summary: "Two branches rest on the same rule, which stands there once with both edges. One of them also rests on a Belief that was retired since. It is marked and still leads to its capture",
          value: { root: entityKey(beliefRef(differ)), ...limits, direction: "upstream", graph: toGraph(branchNodes, branchLinks) },
        },
        missingRecord: {
          summary: "A capture that a Belief cites cannot be found. The edge stays and leads to a gap",
          value: { root, ...limits, direction: "upstream", graph: toGraph([...story.map(record => beliefNode(record)), sourceNode(sources.rule)], story.flatMap(linksOf)) },
        },
        truncated: {
          summary: "With `depth=1`. What is one step further is named as a gap, and 12 more dependents are only counted",
          value: {
            root: entityKey(beliefRef(differ)),
            ...limits,
            depth: 1,
            graph: toGraph([differ, inferred, desktop].map(record => beliefNode(record)), [differ, inferred, desktop].flatMap(linksOf), {
              cut: Object.fromEntries([rule, observed, guessed].map(record => [entityKey(beliefRef(record)), GapReason.DepthLimit])),
              unlisted: 12,
            }),
          },
        },
      },
    },
    getBeliefReplacements: {
      responses: {
        never: { summary: "Nothing was retired here", value: { ref: refOf(rule), current: summaryOf(rule), steps: [], missing: [] } },
        withoutReplacement: { summary: "It was retired, and nothing took its place", value: { ref: refOf(guess), current: null, steps: [{ ...retirement, replacedBy: null }], missing: [] } },
      },
    },
    getBeliefImpact: {
      responses: {
        nothing: {
          summary: "Nothing rests on it",
          value: { ref: refOf(answer), counts: { beliefs: { active: 0, retired: 0 }, tickets: { open: 0, resolved: 0 }, sources: 0 }, beliefs: [], tickets: [], sources: [], unlisted: 0, isComplete: true, notShown: NOT_SHOWN },
        },
      },
    },
    getTicketGraph: {
      responses: {
        missingRecords: {
          summary: "A capture and the judgment that asked cannot be found. Each is named as a gap",
          value: {
            root: entityKey(ticketRef(open)),
            graph: toGraph([ticketNode(open), ...story.map(record => beliefNode(record)), sourceNode(sources.rule)], [
              { type: GraphEdgeType.AskedBy, from: ticketRef(open), to: judgmentRef(judgment) },
              ...asked,
              ...story.flatMap(linksOf),
            ]),
            review: { ...review, at: null, reason: null },
          },
        },
      },
    },
  }
  return { examples, named }
}
