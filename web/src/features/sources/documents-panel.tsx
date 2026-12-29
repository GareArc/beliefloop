import { DocumentAction, type DocumentPreviewView, type DocumentView, type IntakeCapabilities, OperationalState } from "@beliefloop/contracts/http"
import { useNavigate } from "@tanstack/react-router"
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpDown,
  Check,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Eye,
  FileCode2,
  FileText,
  GitCompare,
  Info,
  Loader2,
  MoreHorizontal,
  RotateCcw,
  Search,
  Sparkles,
  Upload,
  X,
} from "lucide-react"
import { type ChangeEvent, type DragEvent, useMemo, useRef, useState } from "react"
import type { ApiInput } from "@/api/client"
import { base64Of } from "@/api/document-file"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { OperationalStateBadge } from "@/components/domain/badges"
import { DocumentTextViewer } from "@/components/domain/code-preview"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { Dropdown, DropdownItem, DropdownLabel, DropdownRadioGroup, DropdownRadioItem, DropdownSeparator } from "@/components/ui/dropdown-menu"
import { EmptyState } from "@/components/ui/empty-state"
import { ErrorText, Field, Input, Textarea } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip } from "@/components/ui/tooltip"
import { DocumentComparisonView } from "@/features/sources/document-comparison-view"
import {
  DOCUMENT_SORT_LABELS,
  type DocumentFilter,
  documentNeedsAttention,
  type DocumentSort,
  documentSummaryCounts,
  filterAndSortDocuments,
} from "@/features/sources/documents-utils"
import { IngestionSummary } from "@/features/sources/ingestion-summary"
import { AdmittedPanel, formatBytes, PROCESSING_REASON_LABELS } from "@/features/sources/intake-helpers"
import { BlockerNote, CostNote } from "@/features/sources/scope-fields"
import { copyToClipboard } from "@/lib/clipboard"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

type DocumentContentInput = ApiInput<"previewDocument">["body"]["content"]
type DocumentFormat = "markdown" | "text"
type InspectTarget = { document: string; version: number; mode?: "version" | "compare" }

function DocumentStatusCell({ version }: { version: DocumentView["versions"][number] }) {
  const { state, reason } = version.status
  const label = PROCESSING_REASON_LABELS[reason]
  const failureMessage = version.processing.failure?.message ?? null

  let toneClass = "text-secondary-text"
  let indicator: React.ReactNode = (
    <span aria-hidden="true" className={cn("size-1.5 flex-none rounded-full", reason === "admitted" ? "bg-green" : "bg-muted-foreground/50")} />
  )

  if (state === OperationalState.Failed || state === OperationalState.Degraded || reason === "failed") {
    toneClass = "font-medium text-destructive"
    indicator = <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-current" />
  } else if (state === OperationalState.Running || reason === "processing") {
    toneClass = "font-medium text-purple"
    indicator = <Loader2 aria-hidden="true" className="size-3 flex-none animate-spin" />
  } else if (state === OperationalState.Waiting || reason === "queued" || reason === "retry_scheduled") {
    toneClass = "font-medium text-warning"
    indicator = <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-current" />
  }

  return (
    <span className={cn("flex w-full min-w-0 items-center gap-1.5 text-xs", toneClass)}>
      {indicator}
      <span className="truncate">{label}</span>
      {failureMessage && (
        <Tooltip
          delayDuration={120}
          content={failureMessage}
          className="max-w-[280px] whitespace-normal border border-hairline bg-card px-3 py-2 leading-relaxed text-foreground"
        >
          <button
            type="button"
            aria-label={`Status details for ${version.document}`}
            className="inline-flex flex-none cursor-help items-center justify-center rounded-full p-0.5 text-current opacity-75 transition-opacity hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            <Info aria-hidden="true" className="size-3.5" />
          </button>
        </Tooltip>
      )}
    </span>
  )
}

function DocumentVersionDrawer({
  target,
  allDocuments,
  onSelectVersion,
  onAddVersion,
  onClose,
}: {
  target: InspectTarget | null
  allDocuments: DocumentView[]
  onSelectVersion: (next: InspectTarget) => void
  onAddVersion: (docName: string) => void
  onClose: () => void
}) {
  const navigate = useNavigate()
  const pushInspect = useUiStore(state => state.pushInspect)
  const showToast = useUiStore(state => state.showToast)
  const [showHash, setShowHash] = useState(false)
  const [copied, setCopied] = useState(false)
  const [drawerMode, setDrawerMode] = useState<"version" | "compare">(target?.mode ?? "version")

  const doc = target ? allDocuments.find(item => item.name === target.document) : undefined
  const canCompare = Boolean(doc && doc.versions.length > 1)
  const activeMode = canCompare ? drawerMode : "version"
  const canAddVersion = Boolean(doc?.allowedActions.includes(DocumentAction.AddVersion))

  const params = target ? { document: target.document, version: target.version } : { document: "_", version: 1 }
  const query = useApiQuery("getDocumentVersion", { params }, { enabled: Boolean(target) && activeMode === "version" })
  const retryMutation = useApiMutation("retryDocumentVersion")

  const versionData = query.data?.version
  const text = query.data?.text
  const admitted = query.data?.admitted

  const handleCopy = async () => {
    if (!text) return
    const ok = await copyToClipboard(text)
    if (ok) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
      showToast("Copied document text")
    } else {
      showToast("Copy unavailable in this browser")
    }
  }

  const handleRetry = () => {
    if (!target) return
    retryMutation.mutate(
      { params: { document: target.document, version: target.version }, body: {} },
      {
        onSuccess: () => showToast(`Retrying ${target.document} v${target.version}`),
        onError: error => showToast(error.message),
      },
    )
  }

  return (
    <Modal
      open={Boolean(target)}
      onOpenChange={open => {
        if (!open) {
          setShowHash(false)
          onClose()
        }
      }}
      title={target ? (activeMode === "compare" ? `${target.document} · Compare` : `${target.document} · v${target.version}`) : "Document version"}
      description="Inspect captured document text, compare versions, and view admitted records."
      modalStyle="sheet-right"
      extra={
        <div className="flex items-center gap-1">
          {canAddVersion && doc && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                onClose()
                onAddVersion(doc.name)
              }}
            >
              <Upload aria-hidden="true" className="size-3.5" />
              <span>Add version</span>
            </Button>
          )}
          {activeMode === "version" && text && (
            <Button size="sm" variant="ghost" onClick={() => void handleCopy()}>
              {copied ? <Check aria-hidden="true" className="size-3.5 text-green" /> : <Copy aria-hidden="true" className="size-3.5" />}
              <span>{copied ? "Copied" : "Copy"}</span>
            </Button>
          )}
        </div>
      }
    >
      <ModalBody className="flex flex-col gap-5">
        {/* Top bar: Version / Compare mode toggle & version pills */}
        {doc && target && doc.versions.length > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ToggleGroup
              type="single"
              aria-label="Document inspection mode"
              value={activeMode}
              onValueChange={next => {
                if (next === "version" || next === "compare") setDrawerMode(next)
              }}
              className="inline-flex items-center gap-0.5 rounded-[7px] bg-inset p-0.5"
            >
              <ToggleGroupItem
                value="version"
                className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
              >
                Version
              </ToggleGroupItem>
              <ToggleGroupItem
                value="compare"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
              >
                <GitCompare aria-hidden="true" className="size-3" />
                <span>Compare</span>
              </ToggleGroupItem>
            </ToggleGroup>

            {activeMode === "version" && (
              <ToggleGroup
                type="single"
                aria-label="Document versions"
                value={String(target.version)}
                onValueChange={next => {
                  if (next) onSelectVersion({ document: doc.name, version: Number(next), mode: "version" })
                }}
                className="gap-1.5"
              >
                {doc.versions.map((ver, index) => (
                  <ToggleGroupItem key={ver.version} value={String(ver.version)} variant="pill-inset">
                    v{ver.version}
                    {index === 0 ? " · latest" : ""}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
          </div>
        )}

        {activeMode === "compare" && doc ? (
          <DocumentComparisonView key={doc.name} doc={doc} />
        ) : (
          <>
            {query.error && <ApiErrorBanner error={query.error} onRetry={() => void query.refetch()} />}

            {query.isLoading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                <span>Loading document version...</span>
              </div>
            ) : versionData && text !== undefined && admitted ? (
              <>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <OperationalStateBadge state={versionData.status.state} />
                    <span className="text-xs font-medium text-secondary-text">{PROCESSING_REASON_LABELS[versionData.status.reason]}</span>
                    {doc?.guidance && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-purple">
                        <Sparkles aria-hidden="true" className="size-3" />
                        <span>Team guidance</span>
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
                    <span>{versionData.format === "markdown" ? "Markdown" : "Plain text"}</span>
                    <span aria-hidden="true" className="opacity-55">
                      ·
                    </span>
                    <span>
                      {versionData.lines} {versionData.lines === 1 ? "line" : "lines"}
                    </span>
                    <span aria-hidden="true" className="opacity-55">
                      ·
                    </span>
                    <span>{formatBytes(versionData.bytes)}</span>
                    <span aria-hidden="true" className="opacity-55">
                      ·
                    </span>
                    <span>
                      {versionData.beliefCount} {versionData.beliefCount === 1 ? "Belief" : "Beliefs"}
                    </span>
                    <span aria-hidden="true" className="opacity-55">
                      ·
                    </span>
                    <span>
                      Added <RelativeTime value={versionData.addedAt} compact />
                    </span>
                    {versionData.maintenance && (
                      <>
                        <span aria-hidden="true" className="opacity-55">
                          ·
                        </span>
                        <span className={versionData.maintenance === "done" ? "text-green" : "text-purple"}>
                          {versionData.maintenance === "done" ? "Guidance check done" : "Guidance check pending"}
                        </span>
                      </>
                    )}
                  </div>

                  <p className="text-xs text-secondary-text">{versionData.coverage}</p>
                </div>

                {versionData.processing.failure && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-[8px] border border-destructive/25 bg-red-bg px-3.5 py-3 text-xs text-destructive"
                  >
                    <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="font-semibold">Processing failed</p>
                      <p className="leading-relaxed">{versionData.processing.failure.message}</p>
                    </div>
                  </div>
                )}

                {versionData.allowedActions.includes("retry") && (
                  <div className="flex items-center gap-2">
                    <Button size="sm" disabled={retryMutation.isPending} onClick={handleRetry}>
                      <RotateCcw aria-hidden="true" className={cn("size-3.5", retryMutation.isPending && "animate-spin")} />
                      <span>{retryMutation.isPending ? "Retrying..." : "Retry version"}</span>
                    </Button>
                  </div>
                )}
                {retryMutation.error && <ApiErrorBanner error={retryMutation.error} />}

                {/* Captured text */}
                <section className="space-y-2">
                  <DocumentTextViewer
                    key={`${versionData.document}:${versionData.version}`}
                    name={versionData.document}
                    contents={text}
                    format={versionData.format === "markdown" ? "markdown" : "text"}
                    header={<h4 className="text-xs font-semibold tracking-[0.02em] text-muted-foreground uppercase">Captured text</h4>}
                    className="bl-scroll max-h-[380px] overflow-y-auto"
                  />
                </section>

                {/* Verification details */}
                <Collapsible open={showHash} onOpenChange={setShowHash} className="rounded-[8px] border border-hairline-subtle bg-inset px-3 py-2">
                  <CollapsibleTrigger asChild>
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center gap-1.5 text-xs font-medium text-secondary-text hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] [&[data-state=open]>svg]:rotate-90"
                    >
                      <ChevronRight aria-hidden="true" className="size-3.5 transition-transform duration-150" />
                      <span>Verification details</span>
                    </button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-2 space-y-1 border-t border-hairline-subtle pt-2 text-xs text-muted-foreground">
                    <div className="flex items-baseline justify-between gap-2">
                      <span>Content hash</span>
                      <code className="break-all font-mono text-[11px] text-secondary-text">{versionData.contentHash}</code>
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <span>Attempts</span>
                      <span className="tabular-nums">{versionData.processing.attempts}</span>
                    </div>
                  </CollapsibleContent>
                </Collapsible>

                <AdmittedPanel
                  admitted={admitted}
                  onInspectSource={ref => pushInspect({ type: "source", ref })}
                  onInspectBelief={ref => pushInspect({ type: "belief", ref })}
                  onOpenFinding={ticketId => {
                    onClose()
                    void navigate({ to: "/findings/$ticketId", params: { ticketId } })
                  }}
                />
              </>
            ) : null}
          </>
        )}
      </ModalBody>
    </Modal>
  )
}

function DocumentUploadDrawer({
  open,
  targetDocument,
  existingNames,
  capabilities,
  onClose,
}: {
  open: boolean
  targetDocument: string | null
  existingNames: Set<string>
  capabilities?: IntakeCapabilities["documents"]
  onClose: () => void
}) {
  const showToast = useUiStore(state => state.showToast)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [inputMode, setInputMode] = useState<"file" | "paste">("file")
  const [name, setName] = useState(targetDocument ?? "")
  const [format, setFormat] = useState<DocumentFormat | "auto">("auto")
  const [pastedText, setPastedText] = useState("")
  const [chosenFile, setChosenFile] = useState<{ fileName: string; bytes: number; base64: string } | null>(null)
  const [guidance, setGuidance] = useState(false)
  const [clientError, setClientError] = useState<string | null>(null)
  const [previewData, setPreviewData] = useState<DocumentPreviewView | null>(null)
  const [dragging, setDragging] = useState(false)

  const previewMutation = useApiMutation("previewDocument")
  const progress = useApiQuery("getIngestionProgress").data
  const addMutation = useApiMutation("addDocument")
  const addVersionMutation = useApiMutation("addDocumentVersion")

  const maxBytes = capabilities?.maxBytes
  const acceptedExtensions = capabilities?.formats.flatMap(item => item.extensions).join(",") ?? ".md,.markdown,.txt"
  const effectiveName = (targetDocument ?? name).trim()
  const isUpdatingExisting = targetDocument !== null || (effectiveName.length > 0 && existingNames.has(effectiveName))

  const resetAll = () => {
    setInputMode("file")
    setName("")
    setFormat("auto")
    setPastedText("")
    setChosenFile(null)
    setGuidance(false)
    setClientError(null)
    setPreviewData(null)
    setDragging(false)
    previewMutation.reset()
    addMutation.reset()
    addVersionMutation.reset()
  }

  const handleClose = () => {
    resetAll()
    onClose()
  }

  const handleFile = async (file: File) => {
    setClientError(null)
    setPreviewData(null)
    if (maxBytes !== undefined && file.size > maxBytes) {
      setClientError(`File is ${formatBytes(file.size)}, which exceeds the ${formatBytes(maxBytes)} limit.`)
      return
    }
    try {
      const base64 = await base64Of(file)
      setChosenFile({ fileName: file.name, bytes: file.size, base64 })
      if (!targetDocument) setName(file.name)
    } catch {
      setClientError("Could not read the selected file.")
    }
  }

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (file) void handleFile(file)
  }

  const handleDrop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files?.[0]
    if (file) void handleFile(file)
  }

  const buildContent = (): DocumentContentInput | null => {
    if (inputMode === "file") {
      if (!chosenFile) {
        setClientError("Select a Markdown or plain text file first.")
        return null
      }
      return { base64: chosenFile.base64 }
    }
    if (!pastedText.trim()) {
      setClientError("Enter or paste document text first.")
      return null
    }
    const byteLength = new TextEncoder().encode(pastedText).length
    if (maxBytes !== undefined && byteLength > maxBytes) {
      setClientError(`Text is ${formatBytes(byteLength)}, which exceeds the ${formatBytes(maxBytes)} limit.`)
      return null
    }
    return { text: pastedText }
  }

  const handlePreview = () => {
    if (!effectiveName) {
      setClientError("Enter a document name before previewing.")
      return
    }
    const content = buildContent()
    if (!content) return
    setClientError(null)
    previewMutation.mutate(
      {
        body: {
          name: effectiveName,
          ...(format !== "auto" ? { format } : {}),
          content,
        },
      },
      {
        onSuccess: data => setPreviewData(data),
        onError: error => setClientError(error.message),
      },
    )
  }

  const handleSubmit = () => {
    if (!effectiveName) {
      setClientError("Enter a document name.")
      return
    }
    const content = buildContent()
    if (!content) return
    setClientError(null)

    if (isUpdatingExisting) {
      addVersionMutation.mutate(
        {
          params: { document: effectiveName },
          body: {
            ...(format !== "auto" ? { format } : {}),
            content,
          },
        },
        {
          onSuccess: updated => {
            showToast(`Added v${updated.versions[0]?.version ?? ""} to ${updated.name}`)
            handleClose()
          },
          onError: error => showToast(error.message),
        },
      )
    } else {
      addMutation.mutate(
        {
          body: {
            name: effectiveName,
            guidance,
            ...(format !== "auto" ? { format } : {}),
            content,
          },
        },
        {
          onSuccess: created => {
            showToast(`Added document ${created.name}`)
            handleClose()
          },
          onError: error => showToast(error.message),
        },
      )
    }
  }

  const isSubmitting = addMutation.isPending || addVersionMutation.isPending
  const submitError = addMutation.error ?? addVersionMutation.error

  return (
    <Modal
      open={open}
      onOpenChange={next => !next && handleClose()}
      title={targetDocument ? `Add version · ${targetDocument}` : "Add team document"}
      description="Upload or paste Markdown or plain text, preview captured lines, and submit."
      modalStyle="sheet-right"
      locked={isSubmitting}
    >
      <ModalBody className="flex flex-col gap-4">
        {capabilities && (
          <div className="flex items-start gap-2 rounded-[8px] bg-inset px-3 py-2 text-xs text-secondary-text">
            <Info aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-purple" />
            <span>
              Supports {capabilities.formats.flatMap(item => item.extensions).join(", ")} up to <strong>{formatBytes(capabilities.maxBytes)}</strong>. Citations
              reference exact line numbers.
            </span>
          </div>
        )}

        {/* Mode toggle */}
        <Tabs
          value={inputMode}
          onValueChange={next => {
            setInputMode(next as "file" | "paste")
            setClientError(null)
            setPreviewData(null)
          }}
        >
          <TabsList variant="segmented" aria-label="Document input method">
            <TabsTrigger value="file" variant="segmented">
              <Upload aria-hidden="true" className="size-3.5" />
              <span>Upload file</span>
            </TabsTrigger>
            <TabsTrigger value="paste" variant="segmented">
              <ClipboardPaste aria-hidden="true" className="size-3.5" />
              <span>Paste text</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {/* Document name */}
        <Field
          label="Document name"
          htmlFor="doc-upload-name"
          required
          hint={
            targetDocument
              ? "Appends a new immutable version under this document name."
              : isUpdatingExisting
                ? "A document with this name already exists — submitting will append a new version."
                : "Include an extension (such as .md or .txt) or pick a format below."
          }
        >
          <Input
            id="doc-upload-name"
            data-initial=""
            value={targetDocument ?? name}
            disabled={targetDocument !== null || isSubmitting}
            onChange={event => {
              setName(event.target.value)
              setPreviewData(null)
              setClientError(null)
            }}
            placeholder="e.g. upload-limits.md"
          />
        </Field>

        {/* Input body */}
        {inputMode === "file" ? (
          <div className="relative space-y-2">
            <input ref={fileInputRef} type="file" accept={acceptedExtensions} onChange={handleFileChange} className="sr-only" />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={event => {
                event.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              className={cn(
                "flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-[10px] border-2 border-dashed px-4 py-8 text-center transition-colors",
                dragging ? "border-purple bg-accent/40" : "border-hairline hover:border-hairline-strong hover:bg-inset",
              )}
            >
              <Upload aria-hidden="true" className="size-5 text-icon" />
              <span className="text-sm font-medium text-foreground">{chosenFile ? chosenFile.fileName : "Click to choose a file, or drag and drop"}</span>
              <span className="text-xs text-muted-foreground">
                {chosenFile
                  ? `${formatBytes(chosenFile.bytes)} ready`
                  : `${acceptedExtensions}${maxBytes !== undefined ? ` · max ${formatBytes(maxBytes)}` : ""}`}
              </span>
            </button>
          </div>
        ) : (
          <>
            <Field label="Format" htmlFor="doc-upload-format">
              <Select
                value={format}
                disabled={isSubmitting}
                onValueChange={next => {
                  setFormat(next as DocumentFormat | "auto")
                  setPreviewData(null)
                }}
              >
                <SelectTrigger id="doc-upload-format" variant="filled">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Infer from name</SelectItem>
                  <SelectItem value="markdown">Markdown</SelectItem>
                  <SelectItem value="text">Plain text</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field label="Document text" htmlFor="doc-upload-text" required>
              <Textarea
                id="doc-upload-text"
                rows={8}
                value={pastedText}
                disabled={isSubmitting}
                onChange={event => {
                  setPastedText(event.target.value)
                  setPreviewData(null)
                  setClientError(null)
                }}
                placeholder="# Team rules&#10;&#10;Paste Markdown or plain text here..."
                className="font-mono text-xs"
              />
            </Field>
          </>
        )}

        {/* Team guidance toggle (only for brand-new documents; defaults to OFF) */}
        {!isUpdatingExisting && (
          <div className="flex items-start justify-between gap-3 rounded-[8px] border border-hairline-subtle bg-inset px-3.5 py-3">
            <div className="space-y-0.5">
              <Label htmlFor="doc-upload-guidance" className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-foreground">
                <Sparkles aria-hidden="true" className="size-3.5 text-purple" />
                <span>Mark as team guidance</span>
              </Label>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Leave off for ordinary reference docs. Enable for authoritative team rules so older Beliefs are automatically checked against new versions.
              </p>
            </div>
            <Switch id="doc-upload-guidance" checked={guidance} onCheckedChange={setGuidance} label="Mark as team guidance" />
          </div>
        )}

        <CostNote progress={progress} item="Each new version" />
        <ErrorText>{clientError}</ErrorText>
        {submitError && <ApiErrorBanner error={submitError} />}

        {/* Preview result */}
        {previewData && (
          <section className="space-y-2.5 rounded-[10px] border border-hairline bg-card p-3.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-foreground">Capture preview</span>
              <span aria-hidden="true" className="text-muted-foreground opacity-55">
                ·
              </span>
              <span className="text-secondary-text">{previewData.format === "markdown" ? "Markdown" : "Plain text"}</span>
              <span aria-hidden="true" className="text-muted-foreground opacity-55">
                ·
              </span>
              <span className="text-muted-foreground tabular-nums">
                {previewData.lines} {previewData.lines === 1 ? "line" : "lines"} · {formatBytes(previewData.bytes)}
              </span>
            </div>
            <p className="text-xs text-secondary-text">{previewData.coverage}</p>

            {previewData.omissions.length > 0 && (
              <div className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] bg-difference-soft px-3 py-2 text-xs text-warning">
                <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
                <div className="space-y-1">
                  <p className="font-semibold">Omissions noted in capture</p>
                  <ul className="list-disc pl-4">
                    {previewData.omissions.map(item => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            <DocumentTextViewer
              key={`${previewData.name}:${previewData.lines}:${previewData.bytes}`}
              name={previewData.name}
              contents={previewData.text}
              format={previewData.format === "markdown" ? "markdown" : "text"}
              className="bl-scroll max-h-[360px] overflow-y-auto"
            />
          </section>
        )}
      </ModalBody>

      <ModalFooter className="border-t border-hairline-subtle">
        <Button type="button" variant="outline" disabled={isSubmitting} onClick={handleClose}>
          Cancel
        </Button>
        <Button type="button" variant="secondary" disabled={previewMutation.isPending || isSubmitting} onClick={handlePreview}>
          <Eye aria-hidden="true" className="size-3.5" />
          <span>{previewMutation.isPending ? "Previewing..." : "Preview"}</span>
        </Button>
        <Button type="button" disabled={isSubmitting} onClick={handleSubmit}>
          <span>{isSubmitting ? "Submitting..." : isUpdatingExisting ? "Add version" : "Add document"}</span>
        </Button>
      </ModalFooter>
    </Modal>
  )
}

function DocumentRow({
  doc,
  onInspect,
  onAddVersion,
  onToggleGuidance,
  onRetryLatest,
  isBusy,
}: {
  doc: DocumentView
  onInspect: (target: InspectTarget) => void
  onAddVersion: (docName: string) => void
  onToggleGuidance: (doc: DocumentView) => void
  onRetryLatest: (doc: DocumentView) => void
  isBusy: boolean
}) {
  const latest = doc.versions[0]!
  const canSetGuidance = doc.allowedActions.includes(DocumentAction.SetGuidance)
  const canAddVersion = doc.allowedActions.includes(DocumentAction.AddVersion)
  const canRetry = latest.allowedActions.includes("retry")
  const hasMultipleVersions = doc.versions.length > 1
  const attention = documentNeedsAttention(doc)

  return (
    <tr className={cn("group border-b border-hairline-subtle transition-colors last:border-b-0 hover:bg-hover/55", attention && "bg-red-bg/25")}>
      {/* Document name */}
      <td className="py-2.5 pr-3 pl-4 align-middle">
        <button
          type="button"
          onClick={() => onInspect({ document: doc.name, version: latest.version, mode: "version" })}
          className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        >
          {latest.format === "markdown" ? (
            <FileCode2 aria-hidden="true" className="size-4 flex-none text-asserted" />
          ) : (
            <FileText aria-hidden="true" className="size-4 flex-none text-icon" />
          )}
          <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            <span title={doc.name} className="truncate text-sm font-medium text-foreground group-hover:text-purple">
              {doc.name}
            </span>
            {doc.guidance && (
              <span className="inline-flex flex-none items-center gap-1 text-[11px] font-medium text-purple">
                <Sparkles aria-hidden="true" className="size-3" />
                <span>Guidance</span>
              </span>
            )}
          </span>
        </button>
      </td>

      {/* Version */}
      <td className="whitespace-nowrap px-2.5 py-2.5 align-middle text-xs tabular-nums">
        <button
          type="button"
          onClick={() => onInspect({ document: doc.name, version: latest.version, mode: hasMultipleVersions ? "compare" : "version" })}
          title={hasMultipleVersions ? `Compare versions of ${doc.name}` : `Inspect ${doc.name} v${latest.version}`}
          className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-secondary-text transition-colors hover:bg-inset hover:text-foreground"
        >
          <span className="font-mono font-semibold text-foreground">v{latest.version}</span>
          {hasMultipleVersions && <span className="text-muted-foreground">· {doc.versions.length} versions</span>}
        </button>
      </td>

      {/* Status */}
      <td className="whitespace-nowrap px-2.5 py-2.5 align-middle">
        <DocumentStatusCell version={latest} />
      </td>

      {/* Beliefs */}
      <td className="whitespace-nowrap px-2.5 py-2.5 text-right align-middle text-xs tabular-nums">
        <span className={latest.beliefCount > 0 ? "font-medium text-foreground" : "text-muted-foreground"}>{latest.beliefCount}</span>
      </td>

      {/* Updated */}
      <td className="whitespace-nowrap px-2.5 py-2.5 text-right align-middle text-xs text-muted-foreground tabular-nums">
        <RelativeTime value={latest.addedAt} compact />
      </td>

      {/* Row actions */}
      <td className="whitespace-nowrap py-2.5 pr-3 pl-2 text-right align-middle">
        <div className="inline-flex items-center justify-end gap-1">
          {canRetry && (
            <Button
              size="sm"
              variant="ghost"
              disabled={isBusy}
              onClick={() => onRetryLatest(doc)}
              className="h-7 px-2 text-xs text-destructive hover:text-destructive"
            >
              <RotateCcw aria-hidden="true" className={cn("size-3", isBusy && "animate-spin")} />
              <span>Retry</span>
            </Button>
          )}
          <Dropdown
            align="end"
            trigger={
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Actions for ${doc.name}`}
                className="size-7 p-0 text-muted-foreground hover:text-foreground"
              >
                <MoreHorizontal aria-hidden="true" className="size-4" />
              </Button>
            }
          >
            <DropdownItem icon={Eye} onSelect={() => onInspect({ document: doc.name, version: latest.version, mode: "version" })}>
              Inspect v{latest.version}
            </DropdownItem>
            {hasMultipleVersions && (
              <DropdownItem icon={GitCompare} onSelect={() => onInspect({ document: doc.name, version: latest.version, mode: "compare" })}>
                Compare versions
              </DropdownItem>
            )}
            {canAddVersion && (
              <DropdownItem icon={Upload} onSelect={() => onAddVersion(doc.name)}>
                Add version
              </DropdownItem>
            )}
            {canSetGuidance && (
              <>
                <DropdownSeparator />
                <DropdownItem icon={Sparkles} disabled={isBusy} onSelect={() => onToggleGuidance(doc)}>
                  {doc.guidance ? "Remove team guidance" : "Mark as team guidance"}
                </DropdownItem>
              </>
            )}
            {canRetry && (
              <>
                <DropdownSeparator />
                <DropdownItem icon={RotateCcw} disabled={isBusy} onSelect={() => onRetryLatest(doc)}>
                  Retry v{latest.version}
                </DropdownItem>
              </>
            )}
          </Dropdown>
        </div>
      </td>
    </tr>
  )
}

export function DocumentsPanel({ canManageSources, capabilities }: { canManageSources: boolean; capabilities?: IntakeCapabilities["documents"] }) {
  const showToast = useUiStore(state => state.showToast)
  const listQuery = useApiQuery("listDocuments")
  const progress = useApiQuery("getIngestionProgress").data
  const setGuidanceMutation = useApiMutation("setDocument")
  const retryMutation = useApiMutation("retryDocumentVersion")

  const [uploadState, setUploadState] = useState<{ open: boolean; targetDocument: string | null }>({ open: false, targetDocument: null })
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null)
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<DocumentFilter>("all")
  const [sort, setSort] = useState<DocumentSort>("updated")
  const [busyDoc, setBusyDoc] = useState<string | null>(null)

  const documents = useMemo(() => listQuery.data?.documents ?? [], [listQuery.data?.documents])
  const existingNames = useMemo(() => new Set(documents.map(doc => doc.name)), [documents])
  const counts = useMemo(() => documentSummaryCounts(documents), [documents])
  const visibleDocuments = useMemo(() => filterAndSortDocuments(documents, { query, filter, sort }), [documents, filter, query, sort])
  const isFiltered = query.trim().length > 0 || filter !== "all"

  const handleToggleGuidance = (doc: DocumentView) => {
    setBusyDoc(doc.name)
    const nextGuidance = !doc.guidance
    setGuidanceMutation.mutate(
      { params: { document: doc.name }, body: { guidance: nextGuidance } },
      {
        onSuccess: () => showToast(nextGuidance ? `Marked ${doc.name} as team guidance` : `Removed team guidance from ${doc.name}`),
        onError: error => showToast(error.message),
        onSettled: () => setBusyDoc(null),
      },
    )
  }

  const handleRetryLatest = (doc: DocumentView) => {
    const latest = doc.versions[0]
    if (!latest) return
    setBusyDoc(doc.name)
    retryMutation.mutate(
      { params: { document: doc.name, version: latest.version }, body: {} },
      {
        onSuccess: () => showToast(`Retrying ${doc.name} v${latest.version}`),
        onError: error => showToast(error.message),
        onSettled: () => setBusyDoc(null),
      },
    )
  }

  const clearFilters = () => {
    setQuery("")
    setFilter("all")
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Capabilities & Add action */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-muted-foreground">
          {capabilities ? (
            <span>
              Accepts {capabilities.formats.flatMap(item => item.extensions).join(", ")} up to <strong>{formatBytes(capabilities.maxBytes)}</strong>. Uploaded
              versions remain permanently as traceable evidence.
            </span>
          ) : (
            <span>Upload Markdown or plain text documents as workspace evidence or team guidance.</span>
          )}
        </div>

        {canManageSources && (
          <Button size="sm" onClick={() => setUploadState({ open: true, targetDocument: null })}>
            <Upload aria-hidden="true" className="size-3.5" />
            <span>Add document</span>
          </Button>
        )}
      </div>

      {progress && progress.documents.accepted > 0 && (
        <IngestionSummary label="Document versions in this workspace" noun={["document version", "document versions"]} counts={progress.documents} />
      )}
      <BlockerNote progress={progress} canManage={canManageSources} />

      {listQuery.error && <ApiErrorBanner error={listQuery.error} onRetry={() => void listQuery.refetch()} />}
      {setGuidanceMutation.error && <ApiErrorBanner error={setGuidanceMutation.error} />}
      {retryMutation.error && <ApiErrorBanner error={retryMutation.error} />}

      {listQuery.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>Loading team documents...</span>
        </div>
      ) : documents.length > 0 ? (
        <>
          {/* Search / Filter / Sort toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative flex min-h-8 min-w-[200px] flex-1 items-center gap-2 rounded-[var(--radius)] bg-input px-2.5 text-muted-foreground focus-within:outline-2 focus-within:outline-[var(--focus)]">
              <Search aria-hidden="true" className="size-3.5 flex-none" />
              <span className="sr-only">Filter documents by name</span>
              <input
                type="search"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Filter documents by name…"
                className="w-full min-w-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setQuery("")}
                  className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              )}
            </label>

            <ToggleGroup
              type="single"
              aria-label="Filter documents"
              value={filter}
              onValueChange={next => {
                if (next === "all" || next === "guidance" || next === "attention") setFilter(next)
              }}
              className="inline-flex items-center gap-0.5 rounded-[7px] bg-inset p-0.5"
            >
              <ToggleGroupItem
                value="all"
                className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
              >
                All <span className="ml-1 text-[11px] text-muted-foreground tabular-nums">{counts.total}</span>
              </ToggleGroupItem>
              <ToggleGroupItem
                value="guidance"
                className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
              >
                Team guidance <span className="ml-1 text-[11px] text-muted-foreground tabular-nums">{counts.guidance}</span>
              </ToggleGroupItem>
              <ToggleGroupItem
                value="attention"
                className={cn(
                  "cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors data-[state=on]:bg-card data-[state=on]:shadow-xs",
                  counts.attention > 0
                    ? "text-destructive data-[state=on]:text-destructive"
                    : "text-secondary-text hover:text-foreground data-[state=on]:text-foreground",
                )}
              >
                Needs attention <span className="ml-1 text-[11px] opacity-80 tabular-nums">{counts.attention}</span>
              </ToggleGroupItem>
            </ToggleGroup>

            <Dropdown
              align="end"
              trigger={
                <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-xs font-medium text-secondary-text">
                  <ArrowUpDown aria-hidden="true" className="size-3.5" />
                  <span>{DOCUMENT_SORT_LABELS[sort]}</span>
                </Button>
              }
            >
              <DropdownLabel>Sort by</DropdownLabel>
              <DropdownRadioGroup value={sort} onValueChange={next => setSort(next as DocumentSort)}>
                {(Object.keys(DOCUMENT_SORT_LABELS) as DocumentSort[]).map(key => (
                  <DropdownRadioItem key={key} value={key}>
                    {DOCUMENT_SORT_LABELS[key]}
                  </DropdownRadioItem>
                ))}
              </DropdownRadioGroup>
            </Dropdown>
          </div>

          {isFiltered && (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="tabular-nums">
                Showing {visibleDocuments.length} of {documents.length} documents
              </span>
              <button type="button" onClick={clearFilters} className="cursor-pointer font-medium text-purple hover:underline">
                Reset filters
              </button>
            </div>
          )}

          {/* High-density documents table */}
          <div className="overflow-hidden rounded-[10px] border border-hairline bg-card">
            {visibleDocuments.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] table-fixed border-collapse text-left">
                  <colgroup>
                    <col />
                    <col className="w-[116px]" />
                    <col className="w-[132px]" />
                    <col className="w-[60px]" />
                    <col className="w-[78px]" />
                    <col className="w-[124px]" />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-hairline-subtle bg-inset/70 text-[11px] font-semibold tracking-[0.02em] text-muted-foreground uppercase">
                      <th scope="col" className="py-2 pr-3 pl-4">
                        Document
                      </th>
                      <th scope="col" className="px-2.5 py-2">
                        Version
                      </th>
                      <th scope="col" className="px-2.5 py-2">
                        Status
                      </th>
                      <th scope="col" className="px-2.5 py-2 text-right">
                        Beliefs
                      </th>
                      <th scope="col" className="px-2.5 py-2 text-right">
                        Updated
                      </th>
                      <th scope="col" className="py-2 pr-3 pl-2 text-right">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleDocuments.map(doc => (
                      <DocumentRow
                        key={doc.name}
                        doc={doc}
                        isBusy={busyDoc === doc.name && (setGuidanceMutation.isPending || retryMutation.isPending)}
                        onInspect={setInspectTarget}
                        onAddVersion={docName => setUploadState({ open: true, targetDocument: docName })}
                        onToggleGuidance={handleToggleGuidance}
                        onRetryLatest={handleRetryLatest}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
                <p className="text-sm font-medium text-foreground">No documents match your filter</p>
                <p className="text-xs text-muted-foreground">Try a different keyword or reset the active filter.</p>
                <Button size="sm" variant="outline" onClick={clearFilters} className="mt-1">
                  Reset filters
                </Button>
              </div>
            )}
          </div>
        </>
      ) : (
        <EmptyState
          icon={FileText}
          title="No team documents added yet"
          description={
            canManageSources
              ? "Add a team rulebook or reference document in Markdown or plain text to give BeliefLoop authoritative context."
              : "Ask a workspace Admin to upload team guidance or reference documents."
          }
        >
          {canManageSources && (
            <Button size="sm" onClick={() => setUploadState({ open: true, targetDocument: null })}>
              <Upload aria-hidden="true" className="size-3.5" />
              <span>Add document</span>
            </Button>
          )}
        </EmptyState>
      )}

      <DocumentUploadDrawer
        key={`${uploadState.open ? "open" : "closed"}:${uploadState.targetDocument ?? ""}`}
        open={uploadState.open}
        targetDocument={uploadState.targetDocument}
        existingNames={existingNames}
        capabilities={capabilities}
        onClose={() => setUploadState({ open: false, targetDocument: null })}
      />

      <DocumentVersionDrawer
        key={inspectTarget ? `${inspectTarget.document}:${inspectTarget.mode ?? "version"}` : "closed"}
        target={inspectTarget}
        allDocuments={documents}
        onSelectVersion={setInspectTarget}
        onAddVersion={docName => setUploadState({ open: true, targetDocument: docName })}
        onClose={() => setInspectTarget(null)}
      />
    </div>
  )
}
