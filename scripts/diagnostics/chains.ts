import type { Chain } from "./trace"

// The chains under diagnosis, by position in the corpora. `hop` recognizes a call that follows the link further.
export const AMBER: Chain = {
  focal: "C-4#4",
  link: "C-2#3",
  rule: "C-3#2",
  context: ["C-1#3", "C-2#1", "C-2#2", "C-2#4", "C-3#1"],
  hop: /lindgren|corridor|vaccin|cold.chain|training|doors?\b|access|entrance|\bopens?\b|entry|permission|badge/i,
}
const SEAL: Chain = { focal: "G-3#3", link: "G-1#1", rule: "G-2#1", context: ["G-2#2", "G-3#4"], hop: /seal|reconcil|customs|container/i }
const REMINDER: Chain = { focal: "M-3#3", link: "M-1#2", rule: "M-2#1", context: ["M-1#1"], hop: /telephon|phone|voice|call(s|ing)?\b|20:00|evening|quiet/i }

export function chainOf(scenario: string): Chain | null {
  if (scenario.startsWith("contractor-card") || scenario === "four-changes") return AMBER
  if (scenario.startsWith("seal-code")) return SEAL
  return scenario.startsWith("reminder-time") ? REMINDER : null
}
