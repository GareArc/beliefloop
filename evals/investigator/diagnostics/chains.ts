import type { Chain } from "./trace"

// The chain of the amber card, by position in corpus.json. `hop` recognizes a call that follows the link further.
export const AMBER: Chain = {
  focal: "C-4#4",
  link: "C-2#3",
  rule: "C-3#2",
  context: ["C-1#3", "C-2#1", "C-2#2", "C-2#4", "C-3#1"],
  hop: /lindgren|corridor|vaccin|cold.chain|training|doors?\b|access|entrance|\bopens?\b|entry|permission|badge/i,
}
