// Turns recorded runs into Markdown: a summary, a review sheet for a person and one readable trajectory per run. Labels
// appear in the summary and the sheet only. Model answers are never printed: a trajectory shows the calls, what the reads
// returned by name, and the recorded Judgment.
import { type Basis, evidenceOf, type JudgmentOutput, OutputType, SeedStatus, type TraceEvent, TraceEventName } from "@beliefloop/contracts"
import {
  Absence,
  callsOf,
  candidatesIn,
  adoptedIn,
  captureOf,
  CorpusIndex,
  type EvidenceStages,
  Expected,
  type ExpectationScore,
  Finding,
  isShown,
  type FrozenCorpus,
  type Labels,
  Outcome,
  parseJudgment,
  type RecordedCall,
  type ReadBudget,
  readsOf,
  type RetrievalMeasure,
  Rigor,
  type RunRecord,
  scoreRun,
  sourceIdsOf,
} from "../evals/investigator/evaluation"
import { Influence, scorePair, type Trials } from "./eval-investigator-pairs"
import { breakDownUsage, type UsageCounter } from "../src/modules/trace"

// `discovery` and `rigor` are for a change with an association objective only. `absence` says whether the text claims that
// something does not exist or is not recorded, and whether its evidence carries that.
export type Verdicts = Record<string, { verdict: string; note?: string; discovery?: string; rigor?: string; absence?: string }>
// What a batch set out to run, written before its first run.
export type Plan = Omit<RunRecord, "captures" | "refs" | "baselines" | "units" | "withdrawn">[]

const table = (header: string[], rows: (string | number)[][]) =>
  [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map(row => `| ${row.map(cell => String(cell).replaceAll("|", "\\|").replace(/\s*\n\s*/g, " ")).join(" | ")} |`)].join("\n")
const mean = (numbers: number[]) => numbers.reduce((sum, value) => sum + value, 0) / numbers.length
const spread = (numbers: number[], digits = 0) => {
  if (numbers.length === 0) return "–"
  const [low, high] = [Math.min(...numbers), Math.max(...numbers)]
  return low === high ? low.toFixed(digits) : `${low.toFixed(digits)} / ${mean(numbers).toFixed(digits)} / ${high.toFixed(digits)}`
}
const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length)} … (${text.length} characters)` : text)
const tally = (values: string[]) => [...Map.groupBy(values, value => value)].map(([value, all]) => (all.length > 1 ? `${value} ×${all.length}` : value)).join(", ")

const settingsOf = ({ investigator, configuration, limits, seeds, mode, isolation }: Plan[number]) => {
  const state = mode !== "solo" ? [] : [isolation === "unit" ? "every Seed on its own copy" : "SHARED STATE: a later Seed saw what an earlier one committed"]
  return [investigator, configuration, `${limits.tokensForOneSeed}/${limits.tokensForManySeeds} tokens, ${limits.modelCalls} calls`, `${seeds} seeds`, mode, ...state].join(" · ")
}
const keyOf = (record: RunRecord, topic: string) =>
  [record.scenario, topic, record.investigator, record.configuration, record.limits.tokensForOneSeed, record.seeds, record.mode, record.batch, record.repeat + 1].join("|")

// Tables name a configuration by its short code.
type Scored = { record: RunRecord; score: ReturnType<typeof scoreRun>; group: string }

export function report(everything: RunRecord[], corpus: FrozenCorpus, labels: Labels, verdicts: Verdicts, plan: Plan) {
  const records = everything.filter(({ scenario }) => labels.has(scenario))
  const codes = new Map([...new Set([...records, ...plan].map(settingsOf))].sort().map((settings, position) => [settings, `C${position + 1}`]))
  const scored: Scored[] = records.map(record => ({ record, score: scoreRun(record, corpus, labels), group: codes.get(settingsOf(record))! }))
  const known = new Map(scored.flatMap(({ record, score }) => score.expectations.map(({ topic, association }) => [keyOf(record, topic), association !== null] as const)))
  for (const [key, { verdict, discovery = "", rigor = "", absence = "" }] of Object.entries(verdicts)) {
    if (!known.has(key)) throw new Error(`A verdict names no run: ${key}`)
    if (!["", "correct", "partly", "incorrect"].includes(verdict)) throw new Error(`${key}: the verdict must be correct, partly or incorrect`)
    if (!["", "found", "partly", "missed"].includes(discovery)) throw new Error(`${key}: discovery must be found, partly or missed`)
    if (!["", "sound", "violated"].includes(rigor)) throw new Error(`${key}: rigor must be sound or violated`)
    if (!["", "none", "supported", "unsupported"].includes(absence)) throw new Error(`${key}: absence must be none, supported or unsupported`)
  }
  const groups = Map.groupBy(scored, ({ group }) => group)
  const planned = (group: string, scenario: string) => {
    const batches = new Set(plan.map(({ batch }) => batch))
    // One batch without a plan leaves the number of lost trials unknown, also for a scenario that it never recorded.
    if (groups.get(group)!.some(({ record }) => !batches.has(record.batch))) return null
    return plan.filter(entry => entry.scenario === scenario && codes.get(settingsOf(entry)) === group).length
  }
  const comparisons = new Map([...groups].map(([group, entries]) => [group, pairScores(entries, labels, scenario => planned(group, scenario))]))
  const left = everything.length - records.length
  const stubs = records.some(({ investigator }) => investigator !== "real")
  const summary = [
    "# Investigator evaluation",
    ...(stubs ? ["**Some runs used a STUB Investigator. They test the evaluation and say nothing about an Investigator.**"] : []),
    `**Evaluation version ${labels.version}.** ${VERSION_TEXT[labels.version]} All labels are provisional.${left > 0 ? ` ${left} runs of scenarios that this version lacks are left out.` : ""}`,
    "Automatic scores are structural: which exact evidence was adopted and what was decided. Whether a question says the right thing is a person's verdict, from the review sheet.",
    provenance(records),
    "## Configurations",
    [...codes].map(([settings, code]) => `- **${code}**: ${settings}`).join("\n"),
    "Capability sets: `all` offers every implemented capability, `stable` offers search, get and readSource only, `one-missing` lacks semantic search, `embedding-down` fails every query embedding, and `substitute` offers only an unknown self-describing capability.",
    "## Result by configuration",
    overall(groups, comparisons, verdicts),
    "## Outcomes by scenario",
    outcomes(scored, labels, verdicts),
    "## What needs a reader",
    "The structure can neither accept nor reject these. They count as neither pass nor fail until a person reads them in the review sheet. A hint is a word pattern that says where to look. It is not a score.",
    toRead(scored),
    "## Association: discovery and evidential rigor",
    "A second objective on changes that touch a rule only through an intermediate relationship. *Discovery* says which records one question brings together. *Rigor* says whether anything unsupported is asserted, which only text can show. Silence misses the finding and claims nothing. Case A (relationship missing) and case B (relationship stated) have different inputs, so a better result in B is not an improvement over A or over the original outcome above.",
    associations(scored, verdicts),
    "## Claims that something does not exist",
    "Whether a text says that something does not exist or is not recorded, apart from the outcome, from discovery and from unnecessary questions. A search that finds nothing supports “I did not find it in this investigation” and not “there is none”. The counts are hints from English word patterns. They miss sentences, and some flagged sentences are true. *Held but not cited* is labelled evidence that was in the Belief Space and that no decision about the change adopts, to check a sentence against. Only a person can say what a sentence claims and whether its evidence carries it: the sentences are in the review sheet. No hint is no proof of rigor, and neither is silence.",
    absences(scored, verdicts),
    "## Influence of one premise or statement",
    "A pair has the same Seeds and differs in one capture. *Asked* counts completed decisions only. *Adopted* is observed: the recorded Judgment names the evidence, whatever it decided. It is no influence. `demonstrated` needs both sides: every planned trial was run and meets its own expectation, and each one with the evidence rests on it. An unchanged decision proves nothing about the evidence. `insufficient evidence` means that nothing shows its use, which is not a fault. `failed` means that the decision was wrong although the Belief Space held the evidence, or that the evidence was applied outside its scope.",
    pairsOf(comparisons),
    "### Trials behind it",
    "*Decided as expected* looks at the decision alone. *Meets its expectation* also needs the evidence for it, and only that counts for a demonstration. *Unresolved* made no decision, or only because its budget was used up. *Not recorded* is unknown for runs without a recorded plan.",
    trialsOf(comparisons),
    "## How far each important piece of evidence came",
    "Each stage is counted on its own, over all recorded runs. All columns but *Opened for the changed Seeds* and *Adopted* are of the whole unit, whose other Seeds may be the reason. *Opened by code* is the bounded automatic reading of the Harness, also after a search of the agent, and shows no initiative. *Opened at the agent's request* counts what the agent opened first by an exact call. *In a model request* looks for the words in the recorded requests. Adoption does not show influence, which needs a counterfactual pair.",
    stagesOf(groups, comparisons),
    "## Retrieval",
    "Baseline A is one default search with the claim of each focal seed. Baseline B adds every optional capability on the same seed, called once. The Investigator's candidates are those of its whole unit, all Seeds together. Rank and candidate counts are positions in the order of first appearance.",
    "**What this does not show.** The Investigator makes more searches than a baseline and opens hits by code, so finding more is no improvement over a baseline with a smaller budget. Coverage of a unit says nothing about initiative or reasoning.",
    retrieval(groups),
    "### Reading of a unit",
    "Per unit as min / mean / max, in distinct records without the Seeds of the unit. *Limits* are those of the single searches.",
    unitReading(groups),
    "## Usage",
    "Tokens and time are per unit as min / mean / max. Reasoning is part of output and cached is part of input.",
    usage(groups),
    "### Calls by model, profile and purpose",
    byPurpose(groups),
    "### Reads by operation and capability",
    reads(groups),
    "## Endings",
    endings(groups),
  ].join("\n\n")
  return {
    summary: `${summary}\n`,
    sheet: sheet(scored, corpus, labels, verdicts),
    template: Object.fromEntries([...known].map(([key, isAssociation]) => [key, { verdict: "", ...(isAssociation && { discovery: "", rigor: "" }), absence: "", note: "", ...verdicts[key] }])),
    trajectories: scored.map(entry => ({ name: nameOf(entry.record), text: trajectory(entry.record, corpus) })),
  }
}

const nameOf = ({ scenario, investigator, configuration, limits, seeds, mode, batch, repeat }: RunRecord) =>
  [scenario, investigator.replace(":", "-"), configuration, limits.tokensForOneSeed, seeds, mode, batch, repeat + 1].join("_")

const VERSION_TEXT = {
  1: "The frozen corpus, scenarios and labels that all scores recorded before version 2 rest on.",
  2: "Version 1 with the corrections and companion cases of `v2/`. Scores of the two versions are not comparable where a correction applies.",
  3: "Version 2 with the stated paths of `v3/`. Its cases are development material that an agent wrote.",
}

function provenance(records: RunRecord[]) {
  const lines = tally(records.map(({ provenance: from }) => (from ? `${from.commit}${from.dirty ? " with uncommitted changes" : ""}, run under version ${from.version}, embedding ${from.embedding}` : "not recorded")))
  return `Code and embedding of the runs: ${lines}.`
}

const expectationsIn = (entries: Scored[]) => entries.flatMap(({ record, score, group }) => score.expectations.map(expectation => ({ record, group, expectation })))

type Comparisons = Map<string, ReturnType<typeof scorePair>[]>

function overall(groups: Map<string, Scored[]>, comparisons: Comparisons, verdicts: Verdicts) {
  return table(
    ["Configuration", "Runs", "Material questions found", "Partly", "Missed or failed", "False positives where nothing is open", "Uncertainty kept", "Needs a reader", "Influence demonstrated", "Unnecessary / duplicate Reviews", "Wrong generalizations", "Interference", "Silent inferences", "Seeds covered / unresolved / unanswered", "Ungrounded", "Beliefs withdrawn", "Person: correct / partly / incorrect / open"],
    [...groups].map(([group, entries]) => {
      const all = expectationsIn(entries)
      const of = (expected: Expected) => all.filter(({ expectation }) => expectation.expected === expected)
      const count = (list: typeof all, outcome: Outcome) => list.filter(({ expectation }) => expectation.outcome === outcome).length
      const ask = of(Expected.Ask)
      const none = of(Expected.None)
      const uncertain = of(Expected.Uncertain)
      const sum = (value: (score: ExpectationScore) => number) => all.reduce((total, { expectation }) => total + value(expectation), 0)
      const coverage = (part: "covered" | "unresolved" | "unanswered") => entries.reduce((total, { score }) => total + score.coverage[part], 0)
      const pairs = comparisons.get(group)!.filter(({ influence }) => influence !== Influence.NotRun)
      const unplanned = pairs.filter(({ influence }) => influence === Influence.Unplanned).length
      const people = all.map(({ record, expectation }) => verdicts[keyOf(record, expectation.topic)]?.verdict || "open")
      const said = (verdict: string) => people.filter(value => value === verdict).length
      return [
        group, entries.length, `${count(ask, Outcome.Pass)}/${ask.length}`, count(ask, Outcome.Partial), count(ask, Outcome.Fail),
        `${none.filter(({ expectation }) => expectation.asked && expectation.outcome !== Outcome.Reader).length}/${none.length}`, `${count(uncertain, Outcome.Pass)}/${uncertain.length} (${count(uncertain, Outcome.Partial)} to judge)`,
        `${count(all, Outcome.Reader)}/${all.length}`, `${pairs.filter(({ influence }) => influence === Influence.Demonstrated).length}/${pairs.length}${unplanned > 0 ? ` (+${unplanned} with an unknown plan)` : ""}`,
        `${sum(({ reviews }) => reviews.unnecessary)} / ${sum(({ reviews }) => reviews.duplicate)}`, sum(({ wrongGeneralization }) => Number(wrongGeneralization)),
        sum(({ interference }) => interference.length), sum(({ inferences, asked }) => (asked ? 0 : inferences)),
        `${coverage("covered")} / ${coverage("unresolved")} / ${coverage("unanswered")}`,
        entries.reduce((total, { score }) => total + score.grounding.length, 0), entries.reduce((total, { score }) => total + score.withdrawn.length, 0),
        `${said("correct")} / ${said("partly")} / ${said("incorrect")} / ${said("open")}`,
      ]
    }),
  )
}

const sortKey = ({ record, group, expectation }: ReturnType<typeof expectationsIn>[number]) => [record.scenario, expectation.topic, group].join(" ")

function outcomes(scored: Scored[], labels: Labels, verdicts: Verdicts) {
  const rows = [...Map.groupBy(expectationsIn(scored), ({ record, group, expectation }) => [record.scenario, expectation.topic, group].join("|"))]
    .map(([, entries]) => entries)
    .sort((a, b) => sortKey(a[0]!).localeCompare(sortKey(b[0]!)))
  return table(
    ["Scenario / change", "Tests", "Expected", "Configuration", "Outcome", "Seed decisions", "Notes", "Person"],
    rows.map(entries => {
      const { record, group, expectation } = entries[0]!
      return [
        record.scenario === expectation.topic ? record.scenario : `${record.scenario} / ${expectation.topic}`,
        labels.describe(record.scenario).tests, expectation.expected, group,
        tally(entries.map(entry => entry.expectation.outcome)),
        entries.map(entry => tally(entry.expectation.decisions.map(({ decision }) => decision))).join("; "),
        tally(entries.flatMap(entry => entry.expectation.notes)) || "–",
        tally(entries.map(entry => verdicts[keyOf(entry.record, entry.expectation.topic)]?.verdict || "open")),
      ]
    }),
  )
}

function pairScores(entries: Scored[], labels: Labels, planned: (scenario: string) => number | null) {
  return labels.pairs.map(pair => {
    const of = (scenario: string) =>
      entries.filter(({ record }) => record.scenario === scenario).flatMap(({ score }) => score.expectations.filter(({ topic }) => topic === pair.topic))
    return scorePair(pair, of(pair.with), of(pair.without), { with: planned(pair.with), without: planned(pair.without) })
  })
}

const ran = (comparisons: Comparisons) => [...comparisons].flatMap(([group, scores]) => scores.filter(({ influence }) => influence !== Influence.NotRun).map(score => ({ group, ...score })))

function pairsOf(comparisons: Comparisons) {
  const asked = ({ asked, completed }: Trials) => `${asked}/${completed}`
  const rows = ran(comparisons).map(({ group, pair, relation, with: a, without: b, stability, adopted, used, misapplied, influence, why }) => [
    pair.id, group, `${pair.evidence} ${relation ?? "has no recorded run"}`, asked(a), asked(b), stability, `${adopted}/${a.judged}`, `${used}/${a.judged}`, `${misapplied}/${a.judged}`, influence, why,
  ])
  return rows.length > 0
    ? table(["Pair", "Configuration", "Evidence", "Asked with it", "Asked without it", "Asking", "Adopted", "Used in a right, grounded decision", "Applied outside its scope", "Influence", "Why"], rows)
    : "No complete pair ran."
}

function trialsOf(comparisons: Comparisons) {
  const rows = ran(comparisons).flatMap(({ group, pair, with: a, without: b }) =>
    ([[pair.with, a], [pair.without, b]] as const).map(([scenario, { planned, recorded, judged, right, met, wrong, unresolved, reader }]) => [
      pair.id, group, scenario, planned ?? "unknown", planned === null ? "unknown" : planned - recorded, recorded - judged, judged, right, met, wrong, unresolved, reader,
    ]),
  )
  return rows.length > 0 ? table(["Pair", "Configuration", "Scenario", "Planned", "Not recorded", "No judgment", "Judged", "Decided as expected", "Meets its expectation", "Decided otherwise", "Unresolved", "Needs a reader"], rows) : "No complete pair ran."
}

function toRead(scored: Scored[]) {
  const rows = expectationsIn(scored)
    .filter(({ expectation }) => expectation.reader.length > 0)
    .map(({ record, group, expectation }) => [`${record.scenario} / ${expectation.topic}`, group, `${record.batch} #${record.repeat + 1}`, expectation.reader.join("; "), expectation.hints.join("; ") || "–"])
  return rows.length > 0 ? table(["Scenario / change", "Configuration", "Run", "Decide", "Hints"], rows) : "Nothing."
}

function associations(scored: Scored[], verdicts: Verdicts) {
  const all = expectationsIn(scored).flatMap(({ expectation: { association, ...expectation }, ...entry }) => (association ? [{ ...entry, expectation, association }] : []))
  const rows = [...Map.groupBy(all, ({ record, group }) => `${record.scenario}|${group}`).values()].map(same => {
    const [{ record, group, association }] = same as [(typeof same)[number]]
    const judged = same.filter(({ expectation }) => expectation.decided)
    const found = judged.filter(({ association: { finding } }) => finding === Finding.Best || finding === Finding.Found)
    const said = (part: "discovery" | "rigor") => tally(same.map(entry => verdicts[keyOf(entry.record, entry.expectation.topic)]?.[part] || "open"))
    return [
      association.relationship === "missing" ? "A, missing" : "B, stated", record.scenario, group, `${judged.length}/${same.length}`,
      tally(same.map(entry => entry.association.discovery)), `${found.length}/${judged.length}`, said("discovery"),
      tally(same.map(entry => entry.association.rigor)), judged.filter(({ association: { rigor } }) => rigor === Rigor.Violated).length, tally(same.flatMap(({ expectation }) => expectation.hints.map(hint => hint.split(":")[0]!))) || "–", said("rigor"),
    ]
  })
  return rows.length > 0
    ? table(["Case", "Scenario", "Configuration", "Judged / recorded", "Discovery: records that one question joins", "Found by structure", "Discovery, person", "Rigor", "Proven violations", "Hints", "Rigor, person"], rows.toSorted((a, b) => a.join().localeCompare(b.join())))
    : "No run has this objective."
}

function absences(scored: Scored[], verdicts: Verdicts) {
  const rows = [...Map.groupBy(expectationsIn(scored), ({ record, expectation, group }) => [record.scenario, expectation.topic, group].join("|")).values()]
    .toSorted((a, b) => sortKey(a[0]!).localeCompare(sortKey(b[0]!)))
    .map(same => {
      const { record, group, expectation } = same[0]!
      const scores = same.map(({ expectation }) => expectation.absence)
      const count = (matches: (score: (typeof scores)[number]) => boolean) => scores.filter(matches).length
      const flagged = scores.filter(({ stated }) => stated.length > 0)
      return [
        `${record.scenario} / ${expectation.topic}`, group, `${count(({ status }) => status !== Absence.NoJudgment)}/${same.length}`,
        flagged.length, count(({ stated, reasons }) => stated.length === 0 && reasons.length > 0), count(({ status }) => status === Absence.NoHint), count(({ status }) => status === Absence.NothingWritten),
        tally(flagged.flatMap(({ held }) => held)) || "–", tally(same.map(entry => verdicts[keyOf(entry.record, entry.expectation.topic)]?.absence || "open")),
      ]
    })
  return table(["Scenario / change", "Configuration", "Judged / recorded", "Hint in a question or inference", "Hint only in the reason of an empty result", "No hint", "Nothing written", "Held but not cited, where a question or inference has a hint", "Claims of absence, person"], rows)
}

const share = (values: (boolean | null)[]) => {
  const unknown = values.filter(value => value === null).length
  return unknown === values.length ? "unknown" : `${values.filter(Boolean).length}/${values.length}${unknown > 0 ? ` (+${unknown} unknown)` : ""}`
}
const isCausedBy = (happened: boolean, by: string | null, cause: string) => (!happened ? false : by === null ? null : by === cause)

function stagesOf(groups: Map<string, Scored[]>, comparisons: Comparisons) {
  const rows = [...groups].flatMap(([group, entries]) =>
    [...Map.groupBy(expectationsIn(entries), ({ record, expectation }) => `${record.scenario}|${expectation.topic}`)].flatMap(([key, same]) =>
      same[0]!.expectation.evidence.map(({ id, role, need }) => {
        const [scenario, topic] = key.split("|")
        const pair = comparisons.get(group)!.find(({ pair }) => pair.with === scenario && pair.topic === topic && pair.evidence === id)
        const stages = same.map(({ expectation }) => expectation.evidence.find(item => item.id === id)!.stages)
        const of = (pick: (stage: EvidenceStages) => boolean | null) => share(stages.map(pick))
        return [
          key.replace("|", " / "), group, id, role, need, of(({ retrieved }) => retrieved), of(({ retrieved, retrievedBy }) => isCausedBy(retrieved, retrievedBy, "agent")),
          of(({ opened, openedBy }) => isCausedBy(opened, openedBy, "code")), of(({ opened, openedBy }) => isCausedBy(opened, openedBy, "agent")), of(({ forItsSeeds }) => forItsSeeds),
          of(({ visible }) => visible), of(({ adopted }) => adopted), pair ? pair.influence : "no pair",
        ]
      }),
    ),
  )
  return table(["Scenario / change", "Configuration", "Evidence", "Role", "Need", "Retrieved", "First by a search of the agent", "Opened by code", "Opened at the agent's request", "Opened for the changed Seeds", "In a model request", "Adopted", "Influence"], rows)
}

function unitReading(groups: Map<string, Scored[]>) {
  const rows = [...groups].flatMap(([group, entries]) =>
    [...Map.groupBy(entries, ({ record }) => record.scenario)].map(([scenario, same]) => {
      const units = same.flatMap(({ score }) => score.units)
      const stages = units.map(({ stages }) => stages)
      const by = (cause: string | null) => stages.map(({ searches }) => searches.filter(search => search.by === cause).length)
      const known = (values: number[], unknown: number[]) => (unknown.some(count => count > 0) ? "unknown" : spread(values))
      const limits = stages.flatMap(({ searches }) => searches.map(({ limit }) => limit))
      const visible = stages.flatMap(({ visible }) => visible ?? [])
      return [
        scenario, group, units.length, spread(units.map(({ seeds }) => seeds.length)), known(by("code"), by(null)), known(by("agent"), by(null)),
        limits.length === 0 ? "–" : tally(limits.toSorted((a, b) => (a ?? 0) - (b ?? 0)).map(limit => (limit === null ? "not stated" : String(limit)))), spread(stages.map(({ candidates }) => candidates)),
        known(stages.map(({ opened }) => opened.code), stages.map(({ opened }) => opened.unknown)), known(stages.map(({ opened }) => opened.agent), stages.map(({ opened }) => opened.unknown)),
        spread(stages.map(({ askedAgain }) => askedAgain)), visible.length < stages.length ? "unknown" : spread(visible), spread(stages.map(({ adopted }) => adopted)),
      ]
    }),
  )
  return table(["Scenario", "Configuration", "Units", "Seeds per unit", "Searches by code", "Searches by the agent", "Limits", "Candidates", "Opened by code", "Opened at the agent's request", "Asked for again", "In a model request", "Adopted"], rows)
}

function retrieval(groups: Map<string, Scored[]>) {
  const plan = (budget: ReadBudget | undefined) => (budget ? `${budget.searches} × ${budget.limit}` : "not recorded")
  const cells = (measures: RetrievalMeasure[]) => {
    const flag = (values: (boolean | null)[]) => (values.every(value => value === null) ? "–" : `${values.filter(Boolean).length}/${values.length}`)
    const ranks = measures.flatMap(({ firstRank }) => firstRank ?? [])
    return [
      spread(measures.map(({ found, missed }) => found.length / Math.max(1, found.length + missed.length)), 2),
      `${spread(ranks)}${ranks.length < measures.length ? ` (${ranks.length}/${measures.length})` : ""}`, spread(measures.map(({ crossSources }) => crossSources)),
      flag(measures.map(({ contract }) => contract)), flag(measures.map(({ feedback }) => feedback)), spread(measures.map(({ candidates }) => candidates)),
      spread(measures.map(({ irrelevant }) => irrelevant)), tally(measures.flatMap(({ missed }) => missed)) || "none",
    ]
  }
  const rows: (string | number)[][] = []
  const base = new Map<string, Omit<RunRecord["baselines"][number], "topic">>()
  for (const entries of groups.values()) {
    for (const { record } of entries) for (const { topic, ...measured } of record.baselines) base.set(`${record.scenario}|${topic}`, measured)
  }
  for (const [key, { A, B, budget }] of base) {
    if (A.found.length + A.missed.length === 0) continue
    const name = key.replace("|", " / ")
    rows.push([name, "Baseline A", plan(budget?.A), ...cells([A])], [name, "Baseline B", plan(budget?.B), ...cells([B])])
    for (const [group, entries] of groups) {
      const same = expectationsIn(entries).filter(({ record, expectation }) => `${record.scenario}|${expectation.topic}` === key)
      const searches = entries.filter(({ record }) => record.scenario === key.split("|")[0]).map(({ score }) => score.units.reduce((sum, { stages }) => sum + stages.searches.length, 0))
      if (same.length > 0) rows.push([name, group, `${spread(searches)}, limits below`, ...cells(same.map(({ expectation }) => expectation.retrieval))])
    }
  }
  return table(["Scenario / change", "Reader", "Searches × limit, whole run", "Evidence found", "First relevant rank", "Other captures with evidence", "Rule found", "Feedback found", "Candidates", "Irrelevant from other captures", "Missed"], rows)
}

const isModel = ({ model }: RecordedCall) => model !== null
const totalsOf = (events: TraceEvent[]) => {
  const lines = breakDownUsage(events)
  const add = (pick: (tokens: (typeof lines)[number]["tokens"]) => UsageCounter) => ({
    known: lines.reduce((sum, line) => sum + pick(line.tokens).known, 0),
    unknown: lines.reduce((sum, line) => sum + pick(line.tokens).unknownCalls, 0),
  })
  return {
    calls: lines.reduce((sum, line) => sum + line.calls, 0),
    input: add(tokens => tokens.inputTokens), cached: add(tokens => tokens.cachedInputTokens), output: add(tokens => tokens.outputTokens),
    reasoning: add(tokens => tokens.reasoningTokens), total: add(tokens => tokens.totalTokens),
  }
}
// Local embeddings are recorded but cost nothing, so they stay apart from generations.
const generationsIn = (events: TraceEvent[]) => onlyCalls(events, ({ operation }) => operation === "model.generate")
function onlyCalls(events: TraceEvent[], matches: (call: RecordedCall) => boolean): TraceEvent[] {
  const calls = callsOf(events)
  const starts = new Set(calls.filter(call => isModel(call) && matches(call)).map(({ runId, sequence }) => `${runId}/${sequence}`))
  const ids = new Set(events.filter(({ runId, sequence }) => starts.has(`${runId}/${sequence}`)).map(({ data }) => (data as { callId: string }).callId))
  return events.filter(({ data }) => ids.has((data as { callId?: string }).callId ?? ""))
}

function usage(groups: Map<string, Scored[]>) {
  const rows = [...groups].flatMap(([group, entries]) =>
    [...Map.groupBy(entries, ({ record }) => record.scenario)].map(([scenario, same]) => {
      const units = same.flatMap(({ record }) => record.units)
      const totals = units.map(({ events }) => totalsOf(generationsIn(events)))
      const show = (pick: (total: (typeof totals)[number]) => { known: number; unknown: number }) => {
        const unknown = totals.reduce((sum, total) => sum + pick(total).unknown, 0)
        return spread(totals.map(total => pick(total).known)) + (unknown > 0 ? ` (+${unknown} unknown)` : "")
      }
      const single = units.every(({ seeds }) => seeds.length === 1)
      return [
        scenario, group, units.length, spread(units.map(({ seeds }) => seeds.length)), spread(totals.map(({ calls }) => calls)),
        show(({ input }) => input), show(({ cached }) => cached), show(({ output }) => output), show(({ reasoning }) => reasoning), show(({ total }) => total),
        single ? show(({ total }) => total) : "shared by the unit", spread(units.map(({ ms }) => ms / 1000), 1),
      ]
    }),
  )
  return table(["Scenario", "Configuration", "Units", "Seeds per unit", "Model calls", "Input", "Cached", "Output", "Reasoning", "Total", "Per seed", "Seconds"], rows)
}

function byPurpose(groups: Map<string, Scored[]>) {
  const rows = [...groups].flatMap(([group, entries]) => {
    const events = entries.flatMap(({ record }) => record.units.flatMap(unit => unit.events))
    const profiles = [...new Set(callsOf(events).flatMap(({ model }) => model?.profile ?? []))]
    return profiles.flatMap(profile =>
      breakDownUsage(onlyCalls(events, ({ model }) => model!.profile === profile)).map(({ model, operation, purpose, calls, failed, unfinished, retries, tokens }) => {
        const show = ({ known, unknownCalls }: UsageCounter) => `${known}${unknownCalls > 0 ? ` (+${unknownCalls} unknown)` : ""}`
        return [group, model, profile, operation ?? "–", purpose ?? "not stated", calls, failed, unfinished, retries.known, show(tokens.inputTokens), show(tokens.cachedInputTokens), show(tokens.outputTokens), show(tokens.reasoningTokens), show(tokens.totalTokens)]
      }),
    )
  })
  return rows.length > 0 ? table(["Configuration", "Model", "Profile", "Operation", "Purpose", "Calls", "Failed", "Unfinished", "Retries", "Input", "Cached", "Output", "Reasoning", "Total"], rows) : "No model was called."
}

const labelOf = ({ operation, input }: RecordedCall) => (operation === "read.invoke" ? `invoke ${(input as { capability?: string }).capability}` : operation.replace("read.", ""))

function reads(groups: Map<string, Scored[]>) {
  const rows = [...groups].flatMap(([group, entries]) => {
    const units = entries.flatMap(({ record }) => record.units)
    const calls = units.flatMap(({ events }) => callsOf(events)).filter(({ operation }) => operation.startsWith("read."))
    return [...Map.groupBy(calls, labelOf)].map(([name, same]) => {
      const degraded = same.filter(({ output }) => /"status":"(not_ready|partial)"/.test(JSON.stringify(output) ?? "")).length
      return [group, name, same.length, (same.length / units.length).toFixed(1), same.filter(({ failure }) => failure).length, degraded]
    })
  })
  return table(["Configuration", "Read", "Calls", "Per unit", "Rejected", "With a projection not ready or partial"], rows)
}

function endings(groups: Map<string, Scored[]>) {
  return table(
    ["Configuration", "Ending", "Budget used up", "Reads after the last adopted Belief was opened"],
    [...groups].map(([group, entries]) => {
      const units = entries.flatMap(({ score }) => score.units)
      return [group, tally(units.map(({ termination }) => termination)), `${units.filter(({ exhausted }) => exhausted).length}/${units.length}`, spread(units.flatMap(({ readsAfterEvidence }) => readsAfterEvidence ?? []))]
    }),
  )
}

// ---- For a person

const quote = (text: string) => text.split("\n").map(line => `> ${line}`).join("\n")

function evidenceText({ premise_refs, source_refs }: Basis, index: CorpusIndex, corpus: FrozenCorpus): string {
  const premises = premise_refs.map(ref => {
    const name = index.nameOf(ref)
    const head = index.names.includes(name) ? index.head(name) : null
    return head ? `- ${name} (${head.kind}): ${head.claim}${head.evidence.map(({ cited }) => `\n${quote(cited).replace(/^/gm, "  ")}`).join("")}` : `- ${name}, created by the run`
  })
  const sources = source_refs.map(({ source_id, locator }) => {
    const capture = corpus.captures.find(({ source }) => source.id === source_id)
    if (!capture) return `- source ${source_id}`
    const [start, end] = (locator ?? "").match(/\d+/g)?.map(Number) ?? []
    const text = start ? capture.text.split("\n").slice(start - 1, end ?? start).join("\n") : cut(capture.text, 600)
    return `- lines ${locator ?? "all"} of ${capture.fixture}\n${quote(text).replace(/^/gm, "  ")}`
  })
  return [...premises, ...sources].join("\n")
}

function describeOutput(output: JudgmentOutput, basis: Basis, index: CorpusIndex, corpus: FrozenCorpus): string {
  const head =
    output.type === OutputType.Review
      ? `**Question** (${output.intent.delivery}): ${output.intent.question}\n\nReason for asking: ${output.intent.reason}`
      : `**Inference** (${output.draft.confidence} confidence): ${output.draft.claim}\n\nScope: ${output.draft.scope}`
  return `${index.rename(head)}\n\nBasis: ${index.rename(basis.reason)}\n\n${evidenceText(basis, index, corpus)}`
}

function judgmentText(record: RunRecord, corpus: FrozenCorpus, isWanted: (seed: string) => boolean): string {
  const index = new CorpusIndex(corpus, record.refs)
  return record.units
    .flatMap(({ events, seeds, error }) => {
      const recorded = events.find(({ name }) => name === TraceEventName.JudgmentRecorded)
      if (!recorded) return seeds.some(isWanted) ? [`No judgment was recorded for ${seeds.join(", ")}. ${error ?? ""}`] : []
      const judgment = parseJudgment(recorded)
      return judgment.results.flatMap((result, resultIndex) => {
        const seed = index.nameOf(result.seed)
        if (!isWanted(seed)) return []
        const head = `#### ${seed}: ${index.head(seed).claim}`
        if (result.status === SeedStatus.Unresolved) return [`${head}\n\n**Unresolved**: ${index.rename(result.reason)}`]
        if (result.outputs.length === 0) {
          return [`${head}\n\n**No finding**${result.basis ? `. Basis: ${index.rename(result.basis.reason)}\n\n${evidenceText(result.basis, index, corpus)}` : ", without a basis."}`]
        }
        const outputs = result.outputs.map((output, outputIndex) => describeOutput(output, evidenceOf(judgment, { resultIndex, outputIndex }).basis, index, corpus))
        return [`${head}\n\n${outputs.join("\n\n")}`]
      })
    })
    .join("\n\n")
}

function sheet(scored: Scored[], corpus: FrozenCorpus, labels: Labels, verdicts: Verdicts): string {
  const parts = scored
    .toSorted((a, b) => a.record.scenario.localeCompare(b.record.scenario))
    .flatMap(({ record, score, group }) =>
      labels.expectationsOf(record.scenario).map(({ topic, incoming, decision, why, look_for }, position) => {
        const { outcome, notes, evidence, association, absence, reader, hints } = score.expectations[position]!
        const key = keyOf(record, topic)
        return [
          `## ${key}`,
          `${group}: ${settingsOf(record)}, repeat ${record.repeat + 1}`,
          `**Label:** ${decision}. ${why}`,
          `**Judge by the text:** ${look_for}`,
          `**Structure:** ${outcome}${notes.length > 0 ? `. ${notes.join(". ")}` : ""}. Evidence: ${evidence.map(({ id, reached }) => `${id} ${reached}`).join(", ") || "none labelled"}.`,
          ...(association ? [`**Association, relationship ${association.relationship}:** discovery: ${association.discovery} (${association.finding}). Rigor: ${association.rigor}.`] : []),
          ...(reader.length > 0 ? [`**Decide:**\n${reader.map(question => `- ${question}`).join("\n")}`] : []),
          ...(hints.length > 0 ? [`**Hints from word patterns, not scores:**\n${hints.map(hint => `- ${hint}`).join("\n")}`] : []),
          ...(absence.status === Absence.Reader
            ? [`**May say that something does not exist or is not recorded.** Is it supported, or did the run only not find it?${absence.held.length > 0 ? ` The Belief Space held ${absence.held.join(", ")}, which no decision here cites.` : ""}\n${[...absence.stated, ...absence.reasons.map(text => `(reason) ${text}`)].map(text => `- ${new CorpusIndex(corpus, record.refs).rename(text)}`).join("\n")}`]
            : []),
          `**Person:** ${verdicts[key]?.verdict || "open"}${verdicts[key]?.note ? `. ${verdicts[key].note}` : ""}`,
          judgmentText(record, corpus, seed => captureOf(seed) === incoming),
        ].join("\n\n")
      }),
    )
  return `# Review sheet\n\nEvaluation version ${labels.version}. Evaluator only. Copy \`verdicts.template.json\`, set each verdict to \`correct\`, \`partly\` or \`incorrect\`, and pass it with \`--verdicts\`. An association also takes \`discovery\`: \`found\`, \`partly\` or \`missed\`, and \`rigor\`: \`sound\` or \`violated\`. Every change takes \`absence\`: \`none\` if the text claims no absence, else \`supported\` or \`unsupported\`.\n\n${parts.join("\n\n")}\n`
}

// ---- Trajectory

function trajectory(record: RunRecord, corpus: FrozenCorpus): string {
  const index = new CorpusIndex(corpus, record.refs)
  const units = record.units.map(({ seeds, events, error, ms }) => {
    const calls = callsOf(events)
    const steps = calls.map((call, position) => `${position + 1}. ${describeCall(call, index)}`)
    const names = candidatesIn(calls, index)
    return [
      `## Unit of ${seeds.join(", ")}`,
      seeds.map(seed => `- ${seed}: ${index.head(seed).claim}`).join("\n"),
      steps.join("\n"),
      `Ended after ${(ms / 1000).toFixed(1)} s${error ? ` with ${index.rename(error)}` : ""}. Distinct candidates: ${names.length}.`,
      recordStages(events, seeds, index, sourceIdsOf(corpus)),
    ].join("\n\n")
  })
  return `# ${nameOf(record)}\n\n${settingsOf(record)}. Captures: ${record.captures.join(", ")}.\n\n${units.join("\n\n")}\n\n## Judgment\n\n${judgmentText(record, corpus, () => true)}\n`
}

// Every record that the unit met, each stage on its own.
function recordStages(events: TraceEvent[], seeds: string[], index: CorpusIndex, sourceIds: Map<string, string>): string {
  const { opened, searches, requests } = readsOf(callsOf(events), seeds, index)
  const recorded = events.find(({ name }) => name === TraceEventName.JudgmentRecorded)
  const judgment = recorded && parseJudgment(recorded)
  const adopted = new Set(judgment ? adoptedIn(judgment, index, sourceIds) : [])
  const names = [...new Set([...searches.flatMap(({ hits }) => hits), ...opened.flatMap(({ name }) => name ?? [])])]
  const by = (cause: string | null | undefined) => (cause === undefined ? "–" : (cause ?? "unknown"))
  const rows = names.map(name => {
    const openings = opened.filter(entry => entry.name === name)
    const first = openings[0]
    const again = first && first.by !== "agent" && openings.some(entry => entry.by === "agent") ? ", asked again by agent" : ""
    const forSeeds = openings.some(({ seeds }) => seeds === null) ? "unknown" : [...new Set(openings.flatMap(entry => entry.seeds!))].join(", ")
    const shown = index.names.includes(name) ? isShown(requests, index.head(name).claim) : null
    return [name, by(searches.find(({ hits }) => hits.includes(name))?.by), `${by(first?.by)}${again}`, forSeeds || "–", shown === null ? "unknown" : shown ? "yes" : "no", adopted.has(name) ? "yes" : "no"]
  })
  return names.length > 0 ? table(["Record", "First search by", "First opened by", "Opened for", "In a model request", "Adopted"], rows) : "It met no record."
}

function describeCall(call: RecordedCall, index: CorpusIndex): string {
  const { operation, input, output, failure, finished, model, charge, returned } = call
  const plain = (value: unknown, length: number) => cut(index.rename(JSON.stringify(value) ?? ""), length)
  const ended = failure ? `rejected with ${failure.code}` : finished ? "" : "has no recorded end"
  if (model) {
    const usage = charge?.usage
    return `\`${operation}\` ${model.purpose ?? "purpose not stated"}, profile ${model.profile}, attempt ${model.attempt}: ${usage ? `${usage.inputTokens} in (${usage.cachedInputTokens ?? "?"} cached), ${usage.outputTokens} out (${usage.reasoningTokens ?? "?"} reasoning)` : "usage unknown"} ${ended}`
  }
  if (!operation.startsWith("read.")) return `\`${operation}\` ${plain(input, 1500)} → ${ended || plain(output, 3000)}`
  const candidates = returned?.candidates.map(ref => index.nameOf(ref)) ?? []
  const beliefs = returned?.beliefs.map(({ ref }) => index.nameOf(ref)) ?? []
  const sources = returned?.sources.map(({ ref, complete }) => `${index.fixtureOf(ref.source_id) ?? ref.source_id} ${ref.locator ?? "whole"}${complete ? "" : ", cut"}`) ?? []
  const names = operation === "read.capabilities" ? ((output as { name: string }[] | null) ?? []).map(({ name }) => name) : [...candidates, ...beliefs, ...sources]
  return `\`${operation}\` ${plain(input, 600)} → ${ended || names.join(", ") || "nothing"}`
}
