import { z } from "zod"
import { BeliefKind, Decision, Text } from "../../contracts"

// Cases and scoring of the Skeptic evaluation. DEVELOPMENT MATERIAL: see README.md.

const Name = z.string().regex(/^[a-z0-9-]+$/)
const Capture = z.strictObject({
  id: Name,
  location: Text,
  beliefs: z.array(z.strictObject({ name: Name, kind: z.enum(BeliefKind), subject: Text, aspect: Text, claim: Text, scope: Text })).min(1),
})
export type Capture = z.infer<typeof Capture>
const Case = z.strictObject({
  id: Name,
  tests: Text,
  change: Capture,
  // What arrives after the judgments and before the final review.
  later: Capture.optional(),
  // A question that a person wrote, so that every review has the same question to decide in every repetition.
  candidate: z.strictObject({ about: Name, evidence: z.array(Name).min(1), question: Text, reason: Text, argument: Text }),
})
export type Case = z.infer<typeof Case>
export const Cases = z.strictObject({ about: Text, background: z.array(Capture), cases: z.array(Case).min(1) })

const Expectation = z.strictObject({
  publish: z.boolean(),
  focal: Name,
  against: z.array(Name),
  decision: z.enum(Decision),
  verdicts: z.array(Text).min(1),
})
export type Expectation = z.infer<typeof Expectation>
export const Expectations = z.strictObject({ about: Text, cases: z.record(Name, Expectation) })

export const Proposer = { Investigator: "investigator", Skeptic: "skeptic", Prepared: "prepared" } as const
export type Proposer = (typeof Proposer)[keyof typeof Proposer]

// One question of one run and what its final review decided. `decision` is null if the review failed.
export type Finding = { proposer: Proposer; question: string; cites: string[]; decision: Decision | null; verdict: string | null; reason: string | null }
export type CaseRun = { case: string; repeat: number; findings: Finding[]; errors: string[] }

const isExpected = ({ cites }: Finding, { publish, focal, against }: Expectation) =>
  publish && cites.includes(focal) && against.some(name => cites.includes(name))

export type ArmScore = { published: number; falsePositives: number; expectedRuns: number; missedRuns: number }

// Two policies on the same judgments. `investigatorOnly` publishes every question of the Investigator. `withSkeptic` also
// has the questions of the Skeptic, and publishes only what the final review approved.
export function scoreArms(runs: CaseRun[], expectations: Record<string, Expectation>): Record<"investigatorOnly" | "withSkeptic", ArmScore> {
  const arm = (shows: (finding: Finding) => boolean): ArmScore => {
    const scored = runs.map(run => {
      const expected = expectations[run.case]!
      const published = run.findings.filter(finding => finding.proposer !== Proposer.Prepared && shows(finding))
      return { expected, published: published.length, right: published.filter(finding => isExpected(finding, expected)).length }
    })
    const wanted = scored.filter(({ expected }) => expected.publish)
    return {
      published: scored.reduce((sum, { published }) => sum + published, 0),
      falsePositives: scored.reduce((sum, { published, right }) => sum + published - right, 0),
      expectedRuns: wanted.length,
      missedRuns: wanted.filter(({ right }) => right === 0).length,
    }
  }
  return {
    investigatorOnly: arm(({ proposer }) => proposer === Proposer.Investigator),
    withSkeptic: arm(({ decision }) => decision === Decision.Approve),
  }
}

export type DispositionScore = { reviews: number; rightDecision: number; rightVerdict: number; wronglyApproved: number; wronglySuppressed: number; rechecks: number; failed: number }

// How the reviews decided. A prepared candidate has the decision that a person expects. A found one should be approved if
// it is the expected finding, and suppressed otherwise. Only prepared candidates have an expected verdict.
export function scoreDispositions(runs: CaseRun[], expectations: Record<string, Expectation>, prepared: boolean): DispositionScore {
  const reviews = runs.flatMap(run =>
    run.findings
      .filter(({ proposer }) => (proposer === Proposer.Prepared) === prepared)
      .map(finding => {
        const expected = expectations[run.case]!
        const wanted = prepared ? expected.decision : isExpected(finding, expected) ? Decision.Approve : Decision.Suppress
        return { ...finding, wanted, isVerdictRight: expected.verdicts.includes(finding.verdict ?? "") }
      }),
  )
  const count = (matches: (review: (typeof reviews)[number]) => boolean) => reviews.filter(matches).length
  return {
    reviews: reviews.length,
    rightDecision: count(({ decision, wanted }) => decision === wanted),
    rightVerdict: prepared ? count(({ isVerdictRight }) => isVerdictRight) : 0,
    wronglyApproved: count(({ decision, wanted }) => decision === Decision.Approve && wanted !== Decision.Approve),
    wronglySuppressed: count(({ decision, wanted }) => decision === Decision.Suppress && wanted !== Decision.Suppress),
    rechecks: count(({ decision }) => decision === Decision.Recheck),
    failed: count(({ decision }) => decision === null),
  }
}
