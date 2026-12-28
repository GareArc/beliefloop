import { type BeliefRef, beliefKey } from "@beliefloop/contracts"
import type { TicketDetail } from "@beliefloop/contracts/http"
import { AtSign, BookmarkCheck, Link2, Search, X } from "lucide-react"
import { useRef, useState } from "react"
import { useApiMutation, useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { KindBadge } from "@/components/domain/badges"
import { MemberAvatar } from "@/components/domain/member-avatar"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

type SelectedRef = {
  ref: BeliefRef
  displayId: string
  claim: string
}

export function FindingComposer({
  ticket,
  draft,
  onDraftChange,
  onOpenResolve,
  onCommentPosted,
}: {
  ticket: TicketDetail
  draft: string
  onDraftChange: (value: string) => void
  onOpenResolve: () => void
  onCommentPosted?: () => void
}) {
  const { members } = useViewer()
  const addComment = useApiMutation("addComment")
  const showToast = useUiStore(state => state.showToast)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false)
  const [citePickerOpen, setCitePickerOpen] = useState(false)
  const [citeSearch, setCiteSearch] = useState("")
  const [selectedMentions, setSelectedMentions] = useState<string[]>([])
  const [selectedRefs, setSelectedRefs] = useState<SelectedRef[]>([])
  const [validationError, setValidationError] = useState("")

  // Active accounts only — historical members cannot be mentioned per contract.
  const activeMembers = members.filter(m => m.isActive)

  const beliefsQuery = useApiQuery(
    "listBeliefs",
    { query: { text: citeSearch.trim() || undefined, limit: 15 } },
    { enabled: citePickerOpen, keepPrevious: true },
  )

  const insertToken = (token: string, stripTrailingAt = false) => {
    const field = textareaRef.current
    if (!field) {
      onDraftChange(`${draft}${draft && !draft.endsWith(" ") ? " " : ""}${token} `)
      return
    }
    const start = field.selectionStart
    const end = field.selectionEnd
    const before = stripTrailingAt ? draft.slice(0, start).replace(/@$/, "") : draft.slice(0, start)
    const next = `${before}${token} ${draft.slice(end)}`
    onDraftChange(next)
    setValidationError("")
    requestAnimationFrame(() => {
      field.focus()
      const caret = before.length + token.length + 1
      field.setSelectionRange(caret, caret)
    })
  }

  const addMention = (memberId: string, name: string, stripTrailingAt = false) => {
    if (!selectedMentions.includes(memberId)) {
      setSelectedMentions(prev => [...prev, memberId])
    }
    insertToken(`@${name}`, stripTrailingAt)
    setMentionPickerOpen(false)
  }

  const addReference = (item: SelectedRef) => {
    const key = beliefKey(item.ref)
    if (!selectedRefs.some(existing => beliefKey(existing.ref) === key)) {
      setSelectedRefs(prev => [...prev, item])
    }
    insertToken(item.displayId)
    setCitePickerOpen(false)
  }

  const handleSubmitComment = () => {
    const trimmed = draft.trim()
    if (!trimmed) {
      setValidationError("Enter a comment before posting.")
      textareaRef.current?.focus()
      return
    }
    addComment.mutate(
      {
        params: { ticketId: ticket.finding.id },
        body: {
          text: trimmed,
          mentions: selectedMentions,
          references: selectedRefs.map(r => r.ref),
        },
      },
      {
        onSuccess: () => {
          onDraftChange("")
          setSelectedMentions([])
          setSelectedRefs([])
          setValidationError("")
          showToast("Comment posted")
          onCommentPosted?.()
        },
      },
    )
  }

  if (!ticket.canComment) return null

  return (
    <div className="mt-5">
      <div className="relative rounded-[10px] border border-hairline-strong bg-card px-3.5 py-3 transition-colors focus-within:border-[var(--focus)] focus-within:shadow-[0_0_0_2px_color-mix(in_srgb,var(--focus)_18%,transparent)]">
        <label htmlFor={`composer-${ticket.finding.id}`} className="sr-only">
          Add a discussion comment or draft a resolution
        </label>
        <textarea
          id={`composer-${ticket.finding.id}`}
          ref={textareaRef}
          rows={2}
          disabled={addComment.isPending}
          placeholder="Add context, @mention a teammate, or draft a conclusion to resolve…"
          value={draft}
          onChange={event => {
            const val = event.target.value
            onDraftChange(val)
            setValidationError("")
            if (val.slice(0, event.target.selectionStart).endsWith("@")) {
              setMentionPickerOpen(true)
            }
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === "Escape" && mentionPickerOpen) {
              event.stopPropagation()
              setMentionPickerOpen(false)
              return
            }
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              handleSubmitComment()
            }
          }}
          className="block max-h-[220px] min-h-[52px] w-full resize-none bg-transparent px-0.5 text-[0.9375rem] leading-relaxed text-foreground placeholder:text-muted-foreground outline-none"
        />

        {/* Attached mentions & belief references */}
        {(selectedMentions.length > 0 || selectedRefs.length > 0) && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-hairline-subtle pt-2">
            {selectedMentions.map(id => {
              const person = activeMembers.find(m => m.id === id)
              if (!person) return null
              return (
                <span key={id} className="inline-flex items-center gap-1 rounded-[5px] bg-selected py-0.5 pr-1 pl-2 text-xs font-medium text-purple">
                  <span>@{person.name}</span>
                  <button
                    type="button"
                    aria-label={`Remove @${person.name}`}
                    onClick={() => setSelectedMentions(prev => prev.filter(x => x !== id))}
                    className="inline-flex size-4 cursor-pointer items-center justify-center rounded-[3px] hover:bg-accent"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </span>
              )
            })}
            {selectedRefs.map(item => {
              const key = beliefKey(item.ref)
              return (
                <span key={key} className="inline-flex items-center gap-1 rounded-[5px] bg-inset py-0.5 pr-1 pl-2 font-mono text-xs text-secondary-text">
                  <BookmarkCheck aria-hidden="true" className="size-3 text-purple" />
                  <span>{item.displayId}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.displayId}`}
                    onClick={() => setSelectedRefs(prev => prev.filter(x => beliefKey(x.ref) !== key))}
                    className="inline-flex size-4 cursor-pointer items-center justify-center rounded-[3px] hover:bg-hover"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </span>
              )
            })}
          </div>
        )}

        {validationError && (
          <p role="alert" className="mt-1.5 text-xs text-destructive">
            {validationError}
          </p>
        )}

        <ApiErrorBanner error={addComment.error} className="mt-2" />

        {/* Composer actions */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <Popover open={mentionPickerOpen} onOpenChange={setMentionPickerOpen}>
            <Tooltip content="Mention teammate">
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="Mention teammate"
                  className={cn(
                    "inline-flex size-[30px] flex-none cursor-pointer items-center justify-center rounded-[6px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                    mentionPickerOpen && "bg-hover text-foreground",
                  )}
                >
                  <AtSign aria-hidden="true" className="size-[17px]" strokeWidth={1.8} />
                </button>
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent
              side="top"
              align="start"
              onOpenAutoFocus={event => event.preventDefault()}
              className="max-h-[260px] w-[min(280px,calc(100vw-24px))] p-1.5"
            >
              <div className="bl-scroll flex max-h-[240px] flex-col gap-0.5 overflow-y-auto">
                {activeMembers.length > 0 ? (
                  activeMembers.map(person => (
                    <button
                      key={person.id}
                      type="button"
                      onClick={() => addMention(person.id, person.name, true)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-hover"
                    >
                      <MemberAvatar member={person} size="xs" />
                      <span className="min-w-0 flex-1 truncate">{person.name}</span>
                      {person.title && <span className="truncate text-[11px] font-normal text-muted-foreground">{person.title}</span>}
                    </button>
                  ))
                ) : (
                  <p className="px-2 py-2 text-center text-xs text-muted-foreground">No active members available.</p>
                )}
              </div>
            </PopoverContent>
          </Popover>

          <Popover open={citePickerOpen} onOpenChange={setCitePickerOpen}>
            <Tooltip content="Cite a Belief (B-xxxxx)">
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="Cite Belief"
                  className={cn(
                    "inline-flex size-[30px] flex-none cursor-pointer items-center justify-center rounded-[6px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                    citePickerOpen && "bg-hover text-foreground",
                  )}
                >
                  <Link2 aria-hidden="true" className="size-[17px]" strokeWidth={1.8} />
                </button>
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent side="top" align="start" className="flex max-h-[340px] w-[min(360px,calc(100vw-24px))] flex-col">
              <div className="flex items-center gap-2 border-b border-hairline-subtle px-2.5 py-2">
                <Search aria-hidden="true" className="size-3.5 flex-none text-muted-foreground" />
                <input
                  type="search"
                  placeholder="Search Beliefs to cite…"
                  value={citeSearch}
                  onChange={event => setCiteSearch(event.target.value)}
                  className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
                />
              </div>
              <div className="bl-scroll flex-1 overflow-y-auto p-1.5">
                {beliefsQuery.isLoading && <p className="px-2 py-3 text-center text-xs text-muted-foreground">Searching Beliefs…</p>}
                {!beliefsQuery.isLoading && (beliefsQuery.data?.items.length ?? 0) === 0 && (
                  <p className="px-2 py-3 text-center text-xs text-muted-foreground">No matching Beliefs found.</p>
                )}
                {(beliefsQuery.data?.items ?? []).map(item => (
                  <button
                    key={beliefKey(item.ref)}
                    type="button"
                    onClick={() => addReference({ ref: item.ref, displayId: item.displayId, claim: item.claim })}
                    className="flex w-full cursor-pointer flex-col gap-0.5 rounded-[6px] px-2.5 py-2 text-left transition-colors hover:bg-hover"
                  >
                    <span className="flex items-center gap-1.5 text-xs">
                      <span className="font-mono font-semibold text-purple">{item.displayId}</span>
                      <KindBadge kind={item.kind} pill />
                      <span className="truncate text-muted-foreground">{item.subject}</span>
                    </span>
                    <span className="line-clamp-2 text-xs text-secondary-text">{item.claim}</span>
                  </button>
                ))}
              </div>
            </PopoverContent>
          </Popover>

          <span className="hidden text-xs text-muted-foreground sm:inline">⌘ Enter to comment</span>

          <div className="ml-auto flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={addComment.isPending} onClick={handleSubmitComment}>
              {addComment.isPending ? "Posting…" : "Comment"}
            </Button>
            <Button size="sm" disabled={addComment.isPending} onClick={onOpenResolve}>
              Resolve & confirm
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
