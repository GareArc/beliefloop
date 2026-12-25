import {
  type Belief,
  beliefKey,
  BeliefKind,
  type BeliefRef,
  covers,
  isCurrent,
  type JsonValue,
  parseLocator,
  ReadStatus,
  type ReturnedReferences,
  type Source,
  SourceLocator,
  type SourceRef,
  type TracedCognitiveRead,
  type TraceRef,
} from "../../../contracts"
import { confirmedLines, isConversation } from "../ingestion"

// Short names that code hands out and the model selects from: S1 a Seed, B1 another Belief, D1 a captured source and F1
// a fragment of one that was read. A model never writes an identifier, so it cannot invent or misspell one that counts.
export type Key = string

// Bytes of one source fragment shown to the model, and characters of one text field of a Belief.
const FRAGMENT_BYTES = 4_000
const FIELD_CHARS = 2_000
// Characters of a claim that stands for a key in recorded text.
const NAME_CHARS = 120
// A key as a word of its own, so not part of "S3-compatible" or "S3.example".
const KEY_WORD = /(?<![\w.-])[SBF]\d+(?![\w-]|\.\w)/g

type Opened = { belief: Belief; head: BeliefRef }
type BeliefEntry = { key: Key; ref: BeliefRef; opened: Opened | null; retrievedFor: Set<Key>; reads: Map<Key, TraceRef> }
// `confirmed` is set on a fragment that holds comments of a discussion: what its final turn confirmed, by the lines and,
// once they were read, by the fragment that holds only them.
type FragmentEntry = { key: Key; ref: SourceRef; source: Source; text: string; reads: Map<Key, TraceRef>; confirmed: string | null }

export type Citation = { source_refs: SourceRef[]; premise_refs: BeliefRef[]; reads: TraceRef[]; problems: string[] }
export type SourceReading = { fragment: Key; isNew: boolean; note?: string } | { problem: string }

const fragmentId = ({ source_id, locator }: SourceRef) => `${source_id} ${locator ?? ""}`
const idOf = (ref: BeliefRef | SourceRef) => ("belief_id" in ref ? beliefKey(ref) : fragmentId(ref))
const traceKey = ({ runId, sequence }: TraceRef) => `${runId}:${sequence}`
const clip = (text: string) => (text.length > FIELD_CHARS ? `${text.slice(0, FIELD_CHARS)} [cut]` : text)
const append = <T>(list: T[], item: T) => (list.includes(item) ? list : [...list, item])

// What one run found, opened and for which Seed. It lives as long as the run and starts empty.
// A search hit is only a name here. Evidence is what an exact read of this run opened for the Seed that cites it, and
// the ledger keeps that read, so that an output can bind it.
// With `isDated` the model also sees when each Belief was recorded.
export function createEvidence(reads: Pick<TracedCognitiveRead, "get" | "readSource">, seeds: BeliefRef[], { isDated }: { isDated: boolean }) {
  const beliefs = new Map<Key, BeliefEntry>()
  const keys = new Map<string, Key>()
  const captures = new Map<Key, string>()
  const fragments = new Map<Key, FragmentEntry>()
  const returned = new Map<string, ReturnedReferences>()
  const conclusions = new Map<string, { start: number; end: number } | null>()

  const add = (key: Key, ref: BeliefRef) => {
    beliefs.set(key, { key, ref, opened: null, retrievedFor: new Set(), reads: new Map() })
    keys.set(beliefKey(ref), key)
    return key
  }
  seeds.forEach((ref, index) => add(`S${index + 1}`, ref))
  const seedKeys = [...beliefs.keys()]

  const keyOf = (ref: BeliefRef): Key => keys.get(beliefKey(ref)) ?? add(`B${beliefs.size - seedKeys.length + 1}`, ref)

  function captureKey(sourceId: string): Key {
    const known = [...captures].find(([, id]) => id === sourceId)?.[0]
    if (known) return known
    const key = `D${captures.size + 1}`
    captures.set(key, sourceId)
    return key
  }

  // One exact read for every named Seed that has none of its own yet. False if no such revision exists.
  async function open(key: Key, forSeeds: Key[]): Promise<boolean> {
    const entry = beliefs.get(key)
    if (!entry) return false
    const lacking = forSeeds.filter(seed => !entry.reads.has(seed))
    if (lacking.length === 0) return true
    const { result, trace } = await reads.get(entry.ref)
    if (result.status === ReadStatus.NotFound) return false
    const { belief, head } = result.value
    entry.opened = { belief, head }
    returned.set(traceKey(trace), { candidates: [], beliefs: [{ ref: entry.ref, kind: belief.kind, isCurrent: isCurrent({ belief, head }) }], sources: [] })
    for (const seed of lacking) entry.reads.set(seed, trace)
    return true
  }

  // The lines that a person confirmed, if this fragment of a discussion holds others too. What a comment says is known to
  // code from its place alone, so the model cannot take it for evidence. The line that names the last speaker may stand in.
  async function conclusionBeyond({ source_id, locator }: SourceRef, source: Source): Promise<{ start: number; end: number } | null> {
    if (!isConversation(source)) return null
    if (!conclusions.has(source_id)) {
      const { result } = await reads.readSource({ source_id })
      conclusions.set(source_id, result.status === ReadStatus.Ok ? confirmedLines(new TextDecoder().decode(result.value.bytes)) : null)
    }
    const confirmed = conclusions.get(source_id)!
    const start = locator === undefined ? 1 : parseLocator(locator)!.start
    return confirmed && start < confirmed.start - 1 ? confirmed : null
  }

  // Reads the named lines, or the whole capture if they do not exist or none are named. A fragment that is too long is read again up to its last whole line,
  // because a cut read supports no citation.
  async function openSource(capture: Key, lines: string | undefined, forSeeds: Key[]): Promise<SourceReading> {
    const source_id = captures.get(capture)
    if (source_id === undefined) return { problem: `${capture} is not a source you were shown` }
    if (lines !== undefined && !SourceLocator.safeParse(lines).success) return { problem: "lines must be L<n> or L<start>-L<end>" }
    const ref: SourceRef = lines === undefined ? { source_id } : { source_id, locator: lines }
    const { result, trace } = await reads.readSource(ref, { maxBytes: FRAGMENT_BYTES })
    if (result.status === ReadStatus.NotFound) {
      if (lines === undefined) return { problem: `${capture} does not exist` }
      const whole = await openSource(capture, undefined, forSeeds)
      if ("problem" in whole) return whole
      return { ...whole, note: [`${capture} has no lines ${lines}. This is what it has.`, whole.note].filter(Boolean).join(" ") }
    }
    const { source, bytes, complete } = result.value
    if (!source.media_type.startsWith("text/")) return { problem: `${capture} is ${source.media_type}, which cannot be shown as text` }
    const text = new TextDecoder().decode(bytes)
    if (!complete) {
      const whole = text.split("\n").length - 1
      if (whole === 0) return { problem: `The first of these lines is longer than ${FRAGMENT_BYTES} bytes, so it cannot be shown` }
      const start = lines === undefined ? 1 : parseLocator(lines)!.start
      const shown = await openSource(capture, `L${start}-L${start + whole - 1}`, forSeeds)
      return "problem" in shown ? shown : { ...shown, note: `Cut after L${start + whole - 1}. Read on from L${start + whole}.` }
    }
    returned.set(traceKey(trace), { candidates: [], beliefs: [], sources: [{ ref, complete }] })
    const known = [...fragments.values()].find(entry => fragmentId(entry.ref) === fragmentId(ref))
    const entry: FragmentEntry = known ?? { key: `F${fragments.size + 1}`, ref, source, text, reads: new Map(), confirmed: null }
    fragments.set(entry.key, entry)
    for (const seed of forSeeds) if (!entry.reads.has(seed)) entry.reads.set(seed, trace)
    const conclusion = await conclusionBeyond(ref, source)
    if (!conclusion) return { fragment: entry.key, isNew: !known }
    const own = `L${conclusion.start}-L${conclusion.end}`
    const reading = await openSource(capture, own, forSeeds)
    entry.confirmed = "fragment" in reading ? reading.fragment : own
    return { fragment: entry.key, isNew: !known, note: `${entry.key} is context only, because it holds comments. What was confirmed is ${own}, which is ${entry.confirmed}.` }
  }

  // Resolves the keys that a statement about one Seed rests on. Whatever was not opened for that Seed is a problem.
  function cite(cited: Key[], seed: Key): Citation {
    const found: Citation = { source_refs: [], premise_refs: [], reads: [], problems: [] }
    for (const key of new Set(cited)) {
      const entry = beliefs.get(key) ?? fragments.get(key)
      const read = entry?.reads.get(seed)
      if (!entry) found.problems.push(captures.has(key) ? `${key} is a source: cite a fragment of it that was read` : `${key} is no evidence you were shown`)
      else if (!read) found.problems.push(`${key} was not opened for ${seed}`)
      else {
        found.reads = append(found.reads, read)
        if (!("text" in entry)) found.premise_refs.push(entry.ref)
        else if (!entry.confirmed) found.source_refs.push(entry.ref)
        else found.problems.push(`${key} holds comments that nobody confirmed, so it is no evidence. Cite ${entry.confirmed} for what was confirmed, and state nothing as a fact that only a comment says`)
      }
    }
    return found
  }

  // Opens exactly what a citation names, for these Seeds. Null if it does not exist or cannot be shown as a whole.
  async function openCitation(ref: SourceRef, forSeeds: Key[]): Promise<Key | null> {
    const reading = await openSource(captureKey(ref.source_id), ref.locator, forSeeds)
    return "fragment" in reading && covers(fragments.get(reading.fragment)!.ref, ref) ? reading.fragment : null
  }

  function nameOf(key: Key): string | undefined {
    const fragment = fragments.get(key)
    if (fragment) return [fragment.source.origin.location, fragment.ref.locator].filter(Boolean).join(" ")
    const claim = beliefs.get(key)?.opened?.belief.claim.trim().replace(/\.$/, "")
    if (!claim) return undefined
    // By code point, because half of a surrogate pair cannot be stored.
    const start = [...claim].slice(0, NAME_CHARS).join("")
    return `"${start === claim ? claim : `${start.trimEnd()}…`}"`
  }

  // What looks like a key but is a word of some record, such as a storage service "S3".
  function wordsLikeKeys(): Set<string> {
    const words = [...beliefs.values()].flatMap(({ opened }) => (opened ? [opened.belief.subject, opened.belief.aspect, opened.belief.claim, opened.belief.scope] : []))
    return new Set([...words, ...[...fragments.values()].map(({ text }) => text)].flatMap(shown => shown.match(/[SBF]\d+/g) ?? []))
  }

  // Keys mean nothing after the run, so recorded text gets the claim or the source location in their place. Only a key
  // that this statement cites is replaced, and none that a record uses as a word.
  function withNames(text: string, cited: Key[]): string {
    const words = wordsLikeKeys()
    return text.replace(KEY_WORD, key => (cited.includes(key) && !words.has(key) ? (nameOf(key) ?? key) : key))
  }

  // The records that a text names by their keys.
  function keysIn(text: string): Key[] {
    const words = wordsLikeKeys()
    return [...new Set(text.match(KEY_WORD) ?? [])].filter(key => (beliefs.has(key) || fragments.has(key)) && !words.has(key))
  }

  // Whether the first key names nothing beside the second: the same Belief, or only lines that this Belief itself cites.
  function isSameRecord(key: Key, other: Key): boolean {
    if (key === other) return true
    const [ref, fragment, known] = [beliefs.get(key)?.ref, fragments.get(key), beliefs.get(other)]
    if (ref) return ref.belief_id === known?.ref.belief_id
    return fragment !== undefined && (known?.opened?.belief.basis.source_refs ?? []).some(cited => covers(cited, fragment.ref))
  }

  // The current Asserted Beliefs opened for this Seed that state these very lines.
  function statedBy(key: Key, seed: Key): Key[] {
    const fragment = fragments.get(key)
    if (!fragment) return []
    const states = ({ opened, reads }: BeliefEntry) =>
      opened !== null && reads.has(seed) && opened.belief.kind === BeliefKind.Asserted && isCurrent(opened) && opened.belief.basis.source_refs.some(cited => covers(cited, fragment.ref))
    return [...beliefs.values()].filter(states).map(({ key }) => key)
  }

  const several = seedKeys.length > 1
  const audience = (entry: { reads: Map<Key, TraceRef> }): Record<string, JsonValue> => (several ? { for: [...entry.reads.keys()] } : {})

  // One opened Belief as the model sees it: its exact text, with keys in place of every reference.
  function record({ key, opened, reads }: BeliefEntry & { opened: Opened }): Record<string, JsonValue> {
    const { belief, head } = opened
    const { source_refs, premise_refs, reason } = belief.basis
    return {
      key,
      kind: belief.kind,
      state: belief.state,
      confidence: belief.confidence,
      subject: clip(belief.subject),
      aspect: clip(belief.aspect),
      claim: clip(belief.claim),
      scope: clip(belief.scope),
      ...(isDated && { recorded: belief.recorded_at }),
      ...(source_refs.length > 0 && {
        sources: source_refs.map(({ source_id, locator }) => [captureKey(source_id), locator].filter(Boolean).join(" ")),
      }),
      ...(premise_refs.length > 0 && { premises: premise_refs.map(keyOf), reason: clip(reason) }),
      ...(belief.retirement_reason && { retired_because: clip(belief.retirement_reason) }),
      ...(head.revision !== belief.revision && { newer_revision: keyOf(head) }),
      ...audience({ reads }),
    }
  }

  function fragmentRecord(entry: FragmentEntry): Record<string, JsonValue> {
    const { key, ref, source, text } = entry
    const start = ref.locator === undefined ? 1 : parseLocator(ref.locator)!.start
    const lines = text.split("\n")
    if (ref.locator === undefined && lines.at(-1) === "") lines.pop()
    return {
      key,
      source: captureKey(ref.source_id),
      lines: ref.locator ?? "whole",
      location: source.origin.location,
      ...(source.origin.version && { version: source.origin.version }),
      coverage: clip(source.coverage),
      ...(entry.confirmed && { context_only: `Holds comments that nobody confirmed. Only ${entry.confirmed} is confirmed` }),
      text: lines.map((line, index) => `L${start + index}| ${line}`).join("\n"),
      ...audience(entry),
    }
  }

  const isOpened = (entry: BeliefEntry): entry is BeliefEntry & { opened: Opened } => entry.opened !== null
  const concerns = (entry: { reads: Map<Key, TraceRef> }, wanted: Key[]) => wanted.some(seed => entry.reads.has(seed))

  return {
    seedKeys,
    open,
    openSource,
    openCitation,
    cite,
    withNames,
    keysIn,
    isSameRecord,
    statedBy,
    keyOf,
    // Notes that a search for these Seeds returned the hit, and names it.
    retrieve(ref: BeliefRef, forSeeds: Key[]): Key {
      const key = keyOf(ref)
      for (const seed of forSeeds) beliefs.get(key)!.retrievedFor.add(seed)
      return key
    },
    refOf: (key: Key): BeliefRef | undefined => beliefs.get(key)?.ref,
    beliefOf: (key: Key): Belief | undefined => beliefs.get(key)?.opened?.belief,
    // An Asserted Belief that was opened as the Active head of its identity, so that a Seed can comply with it.
    isRule(ref: BeliefRef): boolean {
      const opened = beliefs.get(keyOf(ref))?.opened
      return opened != null && opened.belief.kind === BeliefKind.Asserted && isCurrent(opened)
    },
    // The Active head of its Belief when it was opened.
    isCurrent(key: Key): boolean {
      const opened = beliefs.get(key)?.opened
      return opened != null && isCurrent(opened)
    },
    // Observed or asserted, so not a conclusion that nobody has confirmed.
    isFactual: (key: Key): boolean => (beliefs.get(key)?.opened?.belief.kind ?? BeliefKind.Inferred) !== BeliefKind.Inferred,
    headOf: (key: Key): BeliefRef | undefined => beliefs.get(key)?.opened?.head,
    fragmentOf: (key: Key): { ref: SourceRef; source: Source; text: string } | undefined => fragments.get(key),
    // A Belief with this key was opened, for any Seed, so the model has seen its text.
    isShown: (key: Key): boolean => beliefs.get(key)?.opened != null,
    isKnown: (key: Key): boolean => beliefs.has(key),
    // The records behind these keys, as the model sees them.
    show(shown: Key[]): Record<string, JsonValue>[] {
      return shown.flatMap(key => {
        const belief = beliefs.get(key)
        if (belief && isOpened(belief)) return [record(belief)]
        const fragment = fragments.get(key)
        return fragment ? [fragmentRecord(fragment)] : []
      })
    },
    // Everything opened for any of these Seeds, each once, without the Seeds themselves.
    openedFor(wanted: Key[]): Key[] {
      const others = [...beliefs.values()].filter(entry => isOpened(entry) && concerns(entry, wanted) && !wanted.includes(entry.key))
      return [...others, ...[...fragments.values()].filter(entry => concerns(entry, wanted))].map(({ key }) => key)
    },
    // What this Seed's investigation met and what became of each piece, with exact references, for the trace. `adopted` is
    // what the recorded result rests on.
    accountFor(seed: Key, adopted: (BeliefRef | SourceRef)[], setAside: { key: Key; why: string }[]) {
      const met = [...beliefs.values()]
        .filter(({ key, retrievedFor, reads }) => key !== seed && (retrievedFor.has(seed) || reads.has(seed)))
        .map(({ key, ref, reads }) => ({ key, belief: ref, opened: reads.has(seed) }))
      const read = [...fragments.values()].filter(({ reads }) => reads.has(seed)).map(({ key, ref }) => ({ key, source: ref, opened: true }))
      const used = new Set(adopted.map(idOf))
      return [...met, ...read].map(({ opened, ...found }) => {
        if (used.has(idOf("belief" in found ? found.belief : found.source))) return { ...found, use: "adopted" }
        return { ...found, use: opened ? "omitted" : "not_opened", why: setAside.find(({ key }) => key === found.key)?.why ?? null }
      })
    },
    // What a read of this run returned, for the shared evidence check of the contract.
    returned: (read: TraceRef): ReturnedReferences | null => returned.get(traceKey(read)) ?? null,
  }
}
export type Evidence = ReturnType<typeof createEvidence>
