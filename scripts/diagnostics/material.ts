import { type FrozenCorpus, type FrozenHead, loadScenarios, type Scenario } from "../../evals/investigator/evaluation"

const HOME = new URL("../../evals/investigator/", import.meta.url).pathname
const load = async <T>(path: string) => (await Bun.file(path).json()) as T

type Added = { known: string[]; incoming: string[] }
type Criteria = { background: string[]; scenarios: Record<string, Added> }

// The door records with the one thing that their page leaves to the reader: that the names are colours.
function nameColours(head: FrozenHead): FrozenHead {
  if (head.fixture !== "C-2") return head
  const colour = head.subject.toLowerCase()
  return { ...head, subject: `The colour ${colour}`, claim: head.claim.replace(head.subject, `The colour ${colour}`) }
}

// `<scenario>` of the benchmark, `<scenario>+identity` with the clarifying page X-1, `<scenario>+colour` with door records
// that say what their names are, or a scenario of criteria.json.
export async function materialOf(name: string): Promise<{ scenario: Scenario; whole: FrozenCorpus }> {
  const original = await load<FrozenCorpus>(`${HOME}corpus.json`)
  const [id, change] = name.split("+") as [string, string?]
  const found = (await loadScenarios()).find(scenario => scenario.id === id)
  if (found && !change) return { scenario: found, whole: original }
  if (found && change === "colour") return { scenario: found, whole: { ...original, heads: original.heads.map(nameColours) } }
  const extra = await load<FrozenCorpus>(`${HOME}diagnostics/corpus.json`)
  const whole = { ...original, captures: [...original.captures, ...extra.captures], heads: [...original.heads, ...extra.heads] }
  if (found && change === "identity") return { scenario: { ...found, known: [...found.known, "X-1"] }, whole }
  const { background, scenarios } = await load<Criteria>(`${HOME}diagnostics/criteria.json`)
  const own = scenarios[name]
  if (!own) throw new Error(`Unknown material ${name}`)
  return { scenario: { id: name, background, known: own.known, incoming: own.incoming } as Scenario, whole }
}
