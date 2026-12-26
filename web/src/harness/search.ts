import { SignInError } from "@contracts/http"
import { z } from "zod"

export const VIEWS = [
  "inbox",
  "findings",
  "ticket",
  "knowledge",
  "belief",
  "source",
  "analyses",
  "analysis",
  "topics",
  "activity",
  "search",
  "repositories",
  "pull",
  "documents",
  "document",
] as const

// What the harness shows. `id` names the record as its operation does. An exact Belief is `<belief_id>@<revision>`.
export const HarnessSearch = z.object({
  view: z.enum(VIEWS).default("inbox").catch("inbox"),
  id: z.string().optional().catch(undefined),
  locator: z.string().optional().catch(undefined),
  // The number of a pull request or the version of a document.
  number: z.number().optional().catch(undefined),
  // Why a sign-in did not work.
  signInError: z.enum(SignInError).optional().catch(undefined),
})
export type HarnessSearch = z.infer<typeof HarnessSearch>
