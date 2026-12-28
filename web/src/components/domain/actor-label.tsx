import type { ActorRef } from "@beliefloop/contracts"
import { Bot } from "lucide-react"
import { PersonLabel } from "@/components/domain/member-avatar"
import { cn } from "@/lib/utils"

const SYSTEM_ACTOR_LABELS: Record<string, string> = {
  investigator: "Analysis",
  skeptic: "Review engine",
  provider: "Source intake",
  dream: "Knowledge maintenance",
  runtime: "System",
}

export function formatActorKind(kind: string): string {
  return SYSTEM_ACTOR_LABELS[kind] ?? kind
}

export function ActorLabel({ actor, size = "sm", className }: { actor: ActorRef; size?: "xs" | "sm" | "lg"; className?: string }) {
  if (actor.kind === "human") {
    return <PersonLabel memberId={actor.id} size={size} className={className} />
  }
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-medium text-secondary-text", className)}>
      <span className="inline-flex size-[21px] flex-none items-center justify-center rounded-full bg-selected text-purple">
        <Bot aria-hidden="true" className="size-3" />
      </span>
      <span>{formatActorKind(actor.kind)}</span>
    </span>
  )
}
