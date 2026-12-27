import type { Member } from "@contracts/http"
import { UserRound } from "lucide-react"
import { useState } from "react"
import { useViewer } from "@/api/hooks"
import { cn } from "@/lib/utils"

const failedAvatarUrls = new Set<string>()

const AVATAR_TONES = [
  "text-blue bg-[color-mix(in_srgb,var(--blue)_15%,var(--card))]",
  "text-violet bg-[color-mix(in_srgb,var(--violet)_15%,var(--card))]",
  "text-green bg-[color-mix(in_srgb,var(--green)_15%,var(--card))]",
  "text-warning bg-[color-mix(in_srgb,var(--warning)_15%,var(--card))]",
  "text-destructive bg-[color-mix(in_srgb,var(--destructive)_15%,var(--card))]",
] as const

function hashTone(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length] ?? AVATAR_TONES[0]
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return ""
  if (parts.length === 1) return (parts[0] ?? "").slice(0, 2).toUpperCase()
  return `${parts[0]?.[0] ?? ""}${parts[parts.length - 1]?.[0] ?? ""}`.toUpperCase()
}

export function MemberAvatar({
  member,
  name,
  id,
  size = "sm",
  className,
}: {
  member?: Pick<Member, "id" | "name" | "avatarUrl"> | null
  name?: string
  id?: string
  size?: "xs" | "sm" | "lg"
  className?: string
}) {
  const displayName = member?.name ?? name ?? ""
  const seed = member?.id ?? id ?? displayName
  const sizeClass = size === "lg" ? "size-[30px] text-[0.75rem]" : size === "xs" ? "size-[18px] text-[0.625rem]" : "size-[21px] text-[0.6875rem]"
  const avatarUrl = member?.avatarUrl ?? null
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null)
  const isFailed = avatarUrl !== null && (failedAvatarUrls.has(avatarUrl) || failedUrl === avatarUrl)
  const isLoaded = avatarUrl !== null && loadedUrl === avatarUrl

  const letters = initialsOf(displayName)
  return (
    <span
      aria-hidden="true"
      title={displayName || "Member"}
      className={cn(
        "relative inline-flex flex-none items-center justify-center overflow-hidden rounded-full font-semibold leading-none",
        sizeClass,
        seed ? hashTone(seed) : "bg-hover text-muted-foreground",
        className,
      )}
    >
      {letters || <UserRound className="size-3.5" />}
      {avatarUrl && !isFailed && (
        <img
          src={avatarUrl}
          alt=""
          onLoad={() => setLoadedUrl(avatarUrl)}
          onError={() => {
            failedAvatarUrls.add(avatarUrl)
            setFailedUrl(avatarUrl)
          }}
          className={cn("absolute inset-0 size-full object-cover transition-opacity duration-150", isLoaded ? "opacity-100" : "opacity-0")}
        />
      )}
    </span>
  )
}

export function PersonLabel({ memberId, size = "sm", className }: { memberId: string; size?: "xs" | "sm" | "lg"; className?: string }) {
  const { members, nameOf } = useViewer()
  const member = members.find(m => m.id === memberId) ?? null
  const label = member?.name ?? nameOf(memberId)

  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground", className)}>
      <MemberAvatar member={member} id={memberId} name={label} size={size} />
      <span className="truncate">{label}</span>
    </span>
  )
}
