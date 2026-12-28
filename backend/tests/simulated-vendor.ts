import type { ModelMessage } from "@beliefloop/contracts"
import { CONCLUSIONS, DOCUMENTS, PULL_REQUESTS } from "../evals/development/scenario"
import { extracted } from "./ingestion-harness"
import { TWO_DEFAULTS } from "./integration/interaction-support"
import { ask, inference, keyOf, recordsIn, seedAnswer } from "./investigation-harness"

// SIMULATED vendor of the model for the development scenario, with answers that the functions below write. It shows
// structure, order and recovery of the whole path, and says nothing about judgment.

export const WEB_RULE = "Attachments sent from the web editor are limited to 20 MB."
export const MOBILE_RULE = "Attachments sent from the mobile app are limited to 20 MB."
export const WEB_CHANGE = "The upload configuration of the web editor allows attachments of 50 MB"
export const WEB_FIX = "The upload configuration of the web editor allows attachments of 20 MB again"
export const MOBILE_CHANGE = "The upload configuration of the mobile app allows attachments of 50 MB"
export const WEB_CONCLUSION = "The web editor accepts attachments that the rule refuses"
export const [WEB_DEFAULT, MOBILE_DEFAULT] = TWO_DEFAULTS.map(({ claim }) => claim) as [string, string]

// The conclusion stands at the end of the frozen text, so its line depends on the discussion before it.
function atConclusion(belief: ReturnType<typeof extracted>, prompt: string) {
  const line = prompt.match(new RegExp(`^(L\\d+)\\| (?:> )?${CONCLUSIONS.scoped.text.slice(0, 30)}`, "m"))?.[1]
  return line ? { ...belief, evidence: belief.evidence.map(({ quote }) => ({ lines: line, quote })) } : belief
}

// SIMULATED extraction: what each known text states, with its line.
function extract(prompt: string): object[] {
  const stating = (text: string, quote: string, overrides: object) =>
    extracted({ aspect: "Attachment limit", ...overrides, evidence: [{ lines: `L${text.split("\n").indexOf(quote) + 1}`, quote }] })
  const inDiff = (name: keyof typeof PULL_REQUESTS, quote: string, subject: string, claim: string) =>
    prompt.includes(quote) && prompt.includes(PULL_REQUESTS[name].diff.split("\n")[0]!) ? [stating(PULL_REQUESTS[name].diff, quote, { subject, claim, kind: "observed", scope: `${subject}, as merged` })] : []
  if (prompt.includes(CONCLUSIONS.scoped.text)) return TWO_DEFAULTS.map(belief => atConclusion(belief, prompt))
  if (prompt.includes(CONCLUSIONS.empty.text)) return []
  if (prompt.includes(WEB_RULE)) {
    return [
      stating(DOCUMENTS.rule.text, WEB_RULE, { subject: "Web editor", claim: WEB_RULE, scope: "The web editor" }),
      stating(DOCUMENTS.rule.text, MOBILE_RULE, { subject: "Mobile app", claim: MOBILE_RULE, scope: "The mobile app" }),
    ]
  }
  return [
    ...inDiff("webFix", "+max_attachment_mb: 20", "Web editor", WEB_FIX),
    ...inDiff("webLimit", "+max_attachment_mb: 50", "Web editor", WEB_CHANGE),
    ...inDiff("mobileLimit", "+max_attachment_mb: 50", "Mobile app", MOBILE_CHANGE),
  ]
}

export const questionAbout = (claim: string) => `Is this no longer meant to hold: ${claim}`

// SIMULATED judgment: it asks about a change that departs from a statement it was shown, and otherwise nothing.
function investigate(messages: ModelMessage[], isUrgent: boolean, concludes = false): object {
  const shown = recordsIn(messages)
  const against = (seed: string, claim: string) => {
    const evidence = [seed, keyOf(messages, claim)]
    const asked = ask({ question: questionAbout(claim), delivery: isUrgent ? "notify" : "board" })
    return seedAnswer(seed, { comparison: "different", rationale: "The change departs from it", evidence, questions: [{ about: seed, evidence, ...asked }] })
  }
  const concluding = (seed: string) => {
    const evidence = [seed, keyOf(messages, WEB_RULE)]
    const about = { ...ask({ question: questionAbout(WEB_RULE), delivery: "notify" }), against: evidence[1] }
    const conclusion = inference(evidence, { subject: "Web editor", aspect: "Attachment limit", claim: WEB_CONCLUSION, scope: "The web editor", reason: "The change departs from the rule", ask: about })
    return seedAnswer(seed, { comparison: "different", rationale: "The change departs from it", evidence, inferences: [conclusion] })
  }
  const seedsShown = new Map(shown.filter(({ key }) => /^S\d+$/.test(key)).map(({ key, claim }) => [key as string, claim as string]))
  const isShown = (claim: string) => shown.some(record => record.claim === claim)
  const results = [...seedsShown].map(([seed, claim]) => {
    if (claim === WEB_CHANGE) return concludes ? concluding(seed) : against(seed, WEB_RULE)
    if (claim === MOBILE_CHANGE && isShown(MOBILE_DEFAULT)) return against(seed, MOBILE_DEFAULT)
    return seedAnswer(seed)
  })
  return { results }
}

// SIMULATED review: a fix explains the matter away, and anything else stands.
function review(messages: ModelMessage[]): object {
  const claims = recordsIn(messages).map(({ claim }) => claim)
  if (claims.includes(WEB_FIX)) return { verdict: "outdated", rationale: "The limit is back to the rule", evidence: [keyOf(messages, WEB_FIX)] }
  const isAboutMobile = messages.some(({ content }) => typeof content === "string" && content.includes(questionAbout(MOBILE_DEFAULT)))
  const [change, rule] = isAboutMobile ? [MOBILE_CHANGE, MOBILE_DEFAULT] : [WEB_CHANGE, WEB_RULE]
  const records = [keyOf(messages, change), keyOf(messages, rule)]
  return { verdict: "stands", rationale: "The change departs from the rule", evidence: records, link: { kind: "departs_from_rule", records } }
}

// SIMULATED comparison: a question about the same statement repeats the first one.
function compare(messages: ModelMessage[]): object {
  const [open, own] = String(messages[0]!.content).split("New question:")
  const isSame = [WEB_RULE, MOBILE_DEFAULT].some(claim => [open, own].every(text => text!.includes(questionAbout(claim))))
  return { asks: "Whether the statement still holds", closest: "T1", full_answer: "Whether the statement still holds, and why", left_open: null, verdict: isSame ? "repeated" : "distinct", why: "Both ask whether the same statement still holds." }
}

// SIMULATED maintenance: what people concluded replaces the rule, and what was concluded from the rule falls with it.
export function replaceRule(messages: ModelMessage[]): object {
  const { claim } = recordsIn(messages).find(({ key }) => key === "S1")!
  if (claim === WEB_CONCLUSION) return { rationale: "It lost its premise", retire: [{ record: "S1", because: "lost_premise", reason: "The rule was withdrawn" }] }
  if (claim !== WEB_RULE) return { rationale: "Nothing replaces it", retire: [] }
  return { rationale: "People decided otherwise", retire: [{ record: "S1", by: keyOf(messages, WEB_DEFAULT), because: "stated", scope: "same", quote: WEB_DEFAULT, reason: "The answer replaces it" }] }
}

export type VendorOptions = {
  // Whether the answers call a question a priority.
  isUrgent: boolean
  // Whether the Skeptic finds what the Investigator finds.
  skepticAsks: boolean
  // Whether the web change also leads to a conclusion, which the question is then about.
  concludes?: boolean
  // What Dream answers, such as `replaceRule`. Without it, nothing is outdated.
  maintain?: (messages: ModelMessage[]) => object
  // The role of each call, in order.
  asked: string[]
}

// The answer of a chat completion.
export function answerAsVendor(messages: { role: string; content: string }[], options: VendorOptions): object {
    // One system message holds the schema and another one the instructions.
  const isSystem = ({ role }: { role: string }) => role === "system"
  const system = messages.filter(isSystem).map(({ content }) => content).join("\n")
  const rest = messages.filter(message => !isSystem(message)) as ModelMessage[]
  const roles: [RegExp, string, () => object][] = [
    [/You plan/, "plan", () => ({ seeds: [] })],
    [/You investigate changes/, "investigator", () => investigate(rest, options.isUrgent, options.concludes)],
    [/You look for conflicts/, "skeptic", () => options.skepticAsks ? investigate(rest, options.isUrgent) : ({ results: [...new Set(recordsIn(rest).flatMap(({ key }) => (/^S\d+$/.test(key) ? [key] : [])))].map(seed => seedAnswer(seed)) })],
    [/Decide whether the new question only repeats/, "compare", () => compare(rest)],
    [/You make the last check/, "review", () => review(rest)],
    [/You maintain what/, "dream", () => options.maintain?.(rest) ?? { rationale: "Nothing here is outdated", retire: [] }],
    [/(?:)/, "extraction", () => ({ beliefs: extract(rest.map(({ content }) => content).join("\n")) })],
  ]
  const [, role, reply] = roles.find(([pattern]) => pattern.test(system))!
  options.asked.push(role)
  return {
    model: "served",
    choices: [{ message: { role: "assistant", content: JSON.stringify(reply()) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  }
}
