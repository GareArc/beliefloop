import { BeliefKind, BeliefState } from "@contracts"
import { Layers } from "lucide-react"
import { Badge, type BadgeProps } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

const KIND_META: { kind: BeliefKind; variant: BadgeProps["variant"]; description: string }[] = [
  { kind: BeliefKind.Observed, variant: "observed", description: "Read directly from a checked Source with explicit coverage." },
  { kind: BeliefKind.Asserted, variant: "asserted", description: "Stated by a document, contract, or confirmed human feedback." },
  { kind: BeliefKind.Inferred, variant: "inferred", description: "Derived from other Beliefs or Sources; revisable by Dream." },
]

const STATE_META: { state: BeliefState; variant: BadgeProps["variant"]; description: string }[] = [
  { state: BeliefState.Open, variant: "tension", description: "Candidate, unverified, or disputed premise." },
  { state: BeliefState.Held, variant: "outline", description: "Active in current judgments within its scope." },
  { state: BeliefState.Retired, variant: "retired", description: "Out of active search; immutable history remains queryable." },
]

export function BeliefsPage() {
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">Belief Space</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Canonical cognitive atoms (subject, aspect, claim, scope), immutable revisions, and verifiable source basis.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Canonical Kinds</CardTitle>
            <CardDescription>Imported directly from shared contracts.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {KIND_META.map(({ kind, variant, description }) => (
              <div key={kind} className="flex items-start gap-3">
                <Badge variant={variant} className="w-20 justify-center font-mono">
                  {kind}
                </Badge>
                <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Lifecycle States</CardTitle>
            <CardDescription>Usage state in Belief Space, independent of objective truth.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {STATE_META.map(({ state, variant, description }) => (
              <div key={state} className="flex items-start gap-3">
                <Badge variant={variant} className="w-20 justify-center font-mono">
                  {state}
                </Badge>
                <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Layers className="size-4 text-observed" />
            Belief Inspector awaiting read API binding
          </CardTitle>
          <CardDescription>
            Connect Cognitive Interface search, exact revision inspect, and Source range reads here once HTTP routes are exposed.
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  )
}
