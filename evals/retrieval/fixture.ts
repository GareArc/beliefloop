// Retrieval evaluation fixture over the sanitized publishing-defaults inputs. Every draft below is hand-written from the
// capture it cites: what the bytes show, in the scope they cover, and nothing inferred across captures. No draft, query
// or label comes from expectations.json. The relevance labels are this evaluation's own judgment, used only to score
// what search returned. The implementation never sees them.
import type { BeliefDraft } from "../../contracts"

export type Observation = Omit<BeliefDraft, "basis" | "kind"> & { locator?: string; reason: string }

const checked = { state: "active" as const, confidence: "high" as const }

// Keyed by capture ID. One Provider commit per capture, in this order, as the captures were dated.
export const OBSERVATIONS: Record<string, Observation[]> = {
  "S-01": [
    {
      subject: "Community edition createPublication",
      aspect: "Default visibility",
      claim: 'When the input gives no visibility, createPublication publishes the document with visibility "public".',
      scope: "Community edition, src/publishing/create-publication.ts at ce-4a1f. Only the createPublication function was captured.",
      locator: "L5",
      reason: "The fallback of `input.visibility ??` is the literal `public`.",
      ...checked,
    },
  ],
  "S-02": [
    {
      subject: "Enterprise edition createPublication",
      aspect: "Default visibility",
      claim: 'When the input gives no visibility, createPublication publishes the document with visibility "restricted".',
      scope: "Enterprise edition, src/publishing/create-publication.ts at ee-90bc. Only the createPublication function was captured.",
      locator: "L5",
      reason: "The fallback of `input.visibility ??` is the literal `restricted`.",
      ...checked,
    },
  ],
  "S-03": [
    {
      subject: "Shared publishing service",
      aspect: "Callers",
      claim: "The Community and Enterprise editions both publish documents through the shared publishing service.",
      scope: "Platform documentation page about the shared publishing service, version 2025-11.",
      locator: "L3",
      reason: "The overview states that both editions publish through this service.",
      ...checked,
    },
    {
      subject: "Shared publishing service",
      aspect: "Missing visibility",
      claim: "The shared publishing service rejects a request without a visibility and does not choose one. Callers pass public or restricted.",
      scope: "Platform documentation page about the shared publishing service, version 2025-11.",
      locator: "L4-L5",
      reason: "The page lists the two values and says the service rejects a request without one.",
      ...checked,
    },
  ],
  "S-07": [
    {
      subject: "Community workspaces documentation",
      aspect: "Who can create a workspace",
      claim: "Any signed-in member can create a workspace, and no approval is needed.",
      scope: "Community edition docs/workspaces.md at ce-4a1f, the section about creating workspaces.",
      locator: "L3",
      reason: "The section says so in one sentence.",
      ...checked,
    },
  ],
  "S-04": [
    {
      subject: "Enterprise bulk import publishing",
      aspect: "Default visibility",
      claim: 'publishImportedDocuments publishes each imported document with visibility "restricted" when the document has none.',
      scope: "Enterprise edition pull request 218 at ee-c07d, new file src/import/bulk-publish.ts.",
      locator: "L11",
      reason: "The added line falls back to the literal `restricted`.",
      ...checked,
    },
  ],
  "S-05": [
    {
      subject: "Enterprise scheduled publishing",
      aspect: "Default visibility",
      claim: 'runScheduledPublication publishes with visibility "public" when the job has none.',
      scope: "Enterprise edition pull request 224 at ee-d513, new file src/schedule/publish-job.ts.",
      locator: "L10",
      reason: "The added line falls back to the literal `public`.",
      ...checked,
    },
  ],
  "S-06": [
    {
      subject: "Community draft previews",
      aspect: "Audience",
      claim: 'createDraftPreview creates a preview of a draft whose audience is "invited-reviewers".',
      scope: "Community edition pull request 611 at ce-77e0, new file src/drafts/share-preview.ts.",
      locator: "L10",
      reason: "The added code sets the audience to the literal `invited-reviewers`.",
      ...checked,
    },
  ],
  "S-08": [
    {
      subject: "Community workspace creation",
      aspect: "Approval",
      claim: "createWorkspace requests an approval instead of creating the workspace when the member is not an administrator.",
      scope: "Community edition pull request 619 at ce-81aa, src/workspaces/create-workspace.ts.",
      locator: "L6-L8",
      reason: "The added branch returns an approval request for non-administrators.",
      ...checked,
    },
  ],
}

// The reply admitted in the "after feedback" phase as a Teach, with the two concrete assertions it states.
export const REPLY = {
  id: "both-editions",
  assertions: [
    {
      subject: "Community edition publishing",
      aspect: "Intended default visibility",
      claim: "In the Community edition, regular publishing is public by default.",
      scope: "Community edition, regular publishing. Stated by a person in reply to a question.",
      reason: "The reply says so.",
      ...checked,
    },
    {
      subject: "Enterprise edition publishing",
      aspect: "Intended default visibility",
      claim: "In the Enterprise edition, regular publishing is restricted by default.",
      scope: "Enterprise edition, regular publishing. Stated by a person in reply to a question.",
      reason: "The reply says so.",
      ...checked,
    },
  ] satisfies Observation[],
}

// What a case exercises, and which captures this evaluation counts as relevant or as unrelated noise. `seed` names a
// capture whose Belief text becomes the query, as an Investigator would start from a newly admitted change.
export type RetrievalCase = {
  name: string
  exercises: string
  query: { text: string } | { seed: string }
  includeRetired?: boolean
  relevant: string[]
  unrelated: string[]
  phase: "initial" | "after-feedback"
}

export const CASES: RetrievalCase[] = [
  {
    name: "bulk-import-change",
    exercises: "a new Enterprise change as the starting point: cross-product implementations and the shared contract",
    query: { seed: "S-04" },
    relevant: ["S-01", "S-02", "S-03", "S-05"],
    unrelated: ["S-06", "S-07", "S-08"],
    phase: "initial",
  },
  {
    name: "scheduled-job-change",
    exercises: "a second Enterprise change as the starting point",
    query: { seed: "S-05" },
    relevant: ["S-01", "S-02", "S-03", "S-04"],
    unrelated: ["S-06", "S-07", "S-08"],
    phase: "initial",
  },
  {
    name: "exact-identifier",
    exercises: "an exact lexical match on an identifier",
    query: { text: "createPublication" },
    relevant: ["S-01", "S-02"],
    unrelated: ["S-06", "S-07", "S-08"],
    phase: "initial",
  },
  {
    name: "different-wording",
    exercises: "a semantic match with none of the identifiers",
    query: { text: "Which audience can see a newly shared document when nobody picks one?" },
    relevant: ["S-01", "S-02", "S-03", "S-04", "S-05"],
    unrelated: ["S-07", "S-08"],
    phase: "initial",
  },
  {
    name: "chinese-query",
    exercises: "a Chinese query against English Beliefs",
    query: { text: "企业版发布文档时，没有指定可见性会怎样？" },
    relevant: ["S-02", "S-03", "S-04", "S-05"],
    unrelated: ["S-06", "S-07", "S-08"],
    phase: "initial",
  },
  {
    name: "shared-contract",
    exercises: "the shared contract by its behavior",
    query: { text: "What does the publishing service do with a request that has no visibility?" },
    relevant: ["S-03"],
    unrelated: ["S-07", "S-08"],
    phase: "initial",
  },
  {
    name: "misleading-neighbor",
    exercises: "a near neighbor in wording (who may see a preview) that is not about publication defaults",
    query: { text: "Who can see a draft preview before it is published?" },
    relevant: ["S-06"],
    unrelated: ["S-07", "S-08"],
    phase: "initial",
  },
  {
    name: "retired-head-default",
    exercises: "a retired head stays out of default search",
    query: { text: "Can any member create a workspace without approval?" },
    relevant: ["S-08"],
    unrelated: ["S-07"],
    phase: "initial",
  },
  {
    name: "retired-head-explicit",
    exercises: "the same query with retired Beliefs included",
    query: { text: "Can any member create a workspace without approval?" },
    includeRetired: true,
    relevant: ["S-07", "S-08"],
    unrelated: [],
    phase: "initial",
  },
  {
    name: "after-feedback",
    exercises: "the scoped assertions of a reply, next to the observations they explain",
    query: { seed: "S-04" },
    relevant: ["both-editions", "S-02", "S-03"],
    unrelated: ["S-06", "S-07", "S-08"],
    phase: "after-feedback",
  },
]

// The setup retires the S-07 Belief as a Dream would after S-08, only to exercise retired heads. It is fixture setup,
// not a judgment under evaluation.
export const RETIRED = { capture: "S-07", reason: "Superseded: pull request 619 (S-08) adds an approval step." }
