import { DocumentAction, type DocumentPreviewView, type DocumentView, type IntakeCapabilities } from "@contracts/http"
import { useNavigate } from "@tanstack/react-router"
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Eye,
  FileCode2,
  FileText,
  Info,
  Loader2,
  RotateCcw,
  Sparkles,
  Upload,
} from "lucide-react"
import { type ChangeEvent, type DragEvent, useRef, useState } from "react"
import type { ApiInput } from "@/api/client"
import { base64Of } from "@/api/document-file"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { OperationalStateBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { ErrorText, Field, Input, Textarea } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { AdmittedPanel, formatBytes, PROCESSING_REASON_LABELS } from "@/features/sources/intake-helpers"
import { copyToClipboard } from "@/lib/clipboard"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

type DocumentContentInput = ApiInput<"previewDocument">["body"]["content"]
type DocumentFormat = "markdown" | "text"

function LineNumberedText({ text }: { text: string }) {
  const lines = text
    .replace(/\n$/, "")
    .split("\n")
    .map((content, index) => ({ number: index + 1, content }))
  return (
    <div className="bl-scroll max-h-[360px] overflow-auto rounded-[8px] border border-hairline-subtle bg-inset font-mono text-xs leading-relaxed">
      <table className="w-full border-collapse">
        <tbody>
          {lines.map(line => (
            <tr key={line.number} className="hover:bg-[var(--item-hover)]">
              <td className="w-10 select-none border-r border-hairline-subtle px-2.5 py-0.5 text-right text-[11px] text-muted-foreground tabular-nums">
                {line.number}
              </td>
              <td className="px-3 py-0.5 whitespace-pre-wrap break-words text-foreground">{line.content || "\u00A0"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function DocumentVersionDrawer({
  target,
  allDocuments,
  onSelectVersion,
  onClose,
}: {
  target: { document: string; version: number } | null
  allDocuments: DocumentView[]
  onSelectVersion: (next: { document: string; version: number }) => void
  onClose: () => void
}) {
  const navigate = useNavigate()
  const pushInspect = useUiStore(state => state.pushInspect)
  const showToast = useUiStore(state => state.showToast)
  const [showHash, setShowHash] = useState(false)
  const [copied, setCopied] = useState(false)

  const params = target ?? { document: "_", version: 1 }
  const query = useApiQuery("getDocumentVersion", { params }, { enabled: Boolean(target) })
  const retryMutation = useApiMutation("retryDocumentVersion")

  const doc = target ? allDocuments.find(item => item.name === target.document) : undefined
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
      { params: target, body: {} },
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
      title={target ? `${target.document} · v${target.version}` : "Document version"}
      description="Inspect captured document text, ingestion status, and admitted records."
      modalStyle="sheet-right"
      extra={
        text ? (
          <Button size="sm" variant="ghost" onClick={() => void handleCopy()}>
            {copied ? <Check aria-hidden="true" className="size-3.5 text-green" /> : <Copy aria-hidden="true" className="size-3.5" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </Button>
        ) : undefined
      }
    >
      <ModalBody className="flex flex-col gap-5">
        {/* Version switcher */}
        {doc && doc.versions.length > 1 && target && (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Document versions">
            {doc.versions.map((ver, index) => {
              const selected = ver.version === target.version
              return (
                <button
                  key={ver.version}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelectVersion({ document: doc.name, version: ver.version })}
                  className={cn(
                    "cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
                    selected ? "bg-accent text-purple" : "bg-inset text-secondary-text hover:bg-hover hover:text-foreground",
                  )}
                >
                  v{ver.version}
                  {index === 0 ? " · latest" : ""}
                </button>
              )
            })}
          </div>
        )}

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
                  <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-purple">
                    <Sparkles aria-hidden="true" className="size-3" />
                    <span>Team guidance</span>
                  </span>
                )}
                {versionData.maintenance && (
                  <span
                    className={cn(
                      "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium",
                      versionData.maintenance === "done" ? "bg-match-soft text-green" : "bg-inset text-secondary-text",
                    )}
                  >
                    {versionData.maintenance === "done" ? "Guidance check done" : "Guidance check pending"}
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
              </div>

              <p className="text-xs text-secondary-text">{versionData.coverage}</p>
            </div>

            {versionData.processing.failure && (
              <div role="alert" className="flex items-start gap-2.5 rounded-[8px] border border-destructive/25 bg-red-bg px-3.5 py-3 text-xs text-destructive">
                <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none" />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-semibold">Processing failed ({versionData.processing.failure.code})</p>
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
              <h4 className="text-xs font-semibold tracking-[0.02em] text-muted-foreground uppercase">Captured text</h4>
              <LineNumberedText text={text} />
            </section>

            {/* Verification details */}
            <div className="rounded-[8px] border border-hairline-subtle bg-inset px-3 py-2">
              <button
                type="button"
                aria-expanded={showHash}
                onClick={() => setShowHash(prev => !prev)}
                className="flex w-full cursor-pointer items-center gap-1.5 text-xs font-medium text-secondary-text hover:text-foreground"
              >
                {showHash ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronRight aria-hidden="true" className="size-3.5" />}
                <span>Verification details</span>
              </button>
              {showHash && (
                <div className="mt-2 space-y-1 border-t border-hairline-subtle pt-2 text-xs text-muted-foreground">
                  <div className="flex items-baseline justify-between gap-2">
                    <span>Content hash</span>
                    <code className="break-all font-mono text-[11px] text-secondary-text">{versionData.contentHash}</code>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span>Attempts</span>
                    <span className="tabular-nums">{versionData.processing.attempts}</span>
                  </div>
                </div>
              )}
            </div>

            <AdmittedPanel
              admitted={admitted}
              onInspectSource={ref => pushInspect({ type: "source", ref })}
              onInspectBelief={ref => pushInspect({ type: "belief", ref })}
              onOpenFinding={ticketId => {
                onClose()
                void navigate({ to: "/findings", search: { ticket: ticketId } })
              }}
            />
          </>
        ) : null}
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
        setClientError("Select a UTF-8 Markdown or plain text file first.")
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
      description="Upload or paste UTF-8 Markdown or plain text, preview exact captured lines, and submit."
      modalStyle="sheet-right"
      locked={isSubmitting}
    >
      <ModalBody className="flex flex-col gap-4">
        {capabilities && (
          <div className="flex items-start gap-2 rounded-[8px] bg-inset px-3 py-2 text-xs text-secondary-text">
            <Info aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-purple" />
            <span>
              Supports {capabilities.formats.flatMap(item => item.extensions).join(", ")} ({capabilities.encoding}), up to{" "}
              <strong>{formatBytes(capabilities.maxBytes)}</strong>. Citations reference exact line numbers.
            </span>
          </div>
        )}

        {/* Mode toggle */}
        <div className="flex items-center gap-1 rounded-[var(--radius)] bg-inset p-1" role="tablist" aria-label="Document input method">
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === "file"}
            onClick={() => {
              setInputMode("file")
              setClientError(null)
              setPreviewData(null)
            }}
            className={cn(
              "flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[5px] px-3 py-1.5 text-xs font-medium transition-colors",
              inputMode === "file" ? "bg-card text-foreground shadow-xs" : "text-secondary-text hover:text-foreground",
            )}
          >
            <Upload aria-hidden="true" className="size-3.5" />
            <span>Upload file</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === "paste"}
            onClick={() => {
              setInputMode("paste")
              setClientError(null)
              setPreviewData(null)
            }}
            className={cn(
              "flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[5px] px-3 py-1.5 text-xs font-medium transition-colors",
              inputMode === "paste" ? "bg-card text-foreground shadow-xs" : "text-secondary-text hover:text-foreground",
            )}
          >
            <ClipboardPaste aria-hidden="true" className="size-3.5" />
            <span>Paste text</span>
          </button>
        </div>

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
          <div className="space-y-2">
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
              <select
                id="doc-upload-format"
                value={format}
                disabled={isSubmitting}
                onChange={event => {
                  setFormat(event.target.value as DocumentFormat | "auto")
                  setPreviewData(null)
                }}
                className="w-full rounded-[var(--radius)] bg-input px-3 py-2 text-sm text-foreground outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              >
                <option value="auto">Infer from name</option>
                <option value="markdown">Markdown</option>
                <option value="text">Plain text</option>
              </select>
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
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Sparkles aria-hidden="true" className="size-3.5 text-purple" />
                <span>Mark as team guidance</span>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Leave off for ordinary reference docs. Enable for authoritative team rules so Dream checks older Beliefs against new versions.
              </p>
            </div>
            <Switch checked={guidance} onCheckedChange={setGuidance} label="Mark as team guidance" />
          </div>
        )}

        <ErrorText>{clientError}</ErrorText>
        {submitError && <ApiErrorBanner error={submitError} />}

        {/* Preview result */}
        {previewData && (
          <section className="space-y-2.5 rounded-[10px] border border-hairline bg-card p-3.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-foreground">Capture preview</span>
              <span className="rounded bg-inset px-1.5 py-0.5 text-[11px] text-secondary-text">
                {previewData.format === "markdown" ? "Markdown" : "Plain text"}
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

            <LineNumberedText text={previewData.text} />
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

function DocumentCard({
  doc,
  onInspectVersion,
  onAddVersion,
}: {
  doc: DocumentView
  onInspectVersion: (target: { document: string; version: number }) => void
  onAddVersion: (docName: string) => void
}) {
  const showToast = useUiStore(state => state.showToast)
  const setGuidanceMutation = useApiMutation("setDocument")

  const latest = doc.versions[0]!
  const canSetGuidance = doc.allowedActions.includes(DocumentAction.SetGuidance)
  const canAddVersion = doc.allowedActions.includes(DocumentAction.AddVersion)

  const handleToggleGuidance = (nextGuidance: boolean) => {
    setGuidanceMutation.mutate(
      { params: { document: doc.name }, body: { guidance: nextGuidance } },
      {
        onSuccess: () => showToast(nextGuidance ? `Marked ${doc.name} as team guidance` : `Removed team guidance from ${doc.name}`),
        onError: error => showToast(error.message),
      },
    )
  }

  return (
    <article className="flex flex-col gap-3 rounded-[10px] border border-hairline bg-card p-4 transition-colors hover:border-hairline-strong">
      <div className="flex flex-wrap items-start gap-3">
        <button
          type="button"
          onClick={() => onInspectVersion({ document: doc.name, version: latest.version })}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        >
          {latest.format === "markdown" ? (
            <FileCode2 aria-hidden="true" className="mt-0.5 size-4 flex-none text-asserted" />
          ) : (
            <FileText aria-hidden="true" className="mt-0.5 size-4 flex-none text-icon" />
          )}
          <span className="min-w-0 flex-1 space-y-1">
            <span className="flex flex-wrap items-center gap-2">
              <strong className="truncate text-sm font-semibold text-foreground">{doc.name}</strong>
              <span className="rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] text-secondary-text">v{latest.version}</span>
              {doc.guidance && (
                <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-purple">
                  <Sparkles aria-hidden="true" className="size-3" />
                  <span>Team guidance</span>
                </span>
              )}
              <OperationalStateBadge state={latest.status.state} />
              <span className="text-xs font-medium text-secondary-text">{PROCESSING_REASON_LABELS[latest.status.reason]}</span>
            </span>

            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
              <span>{latest.format === "markdown" ? "Markdown" : "Plain text"}</span>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              <span>
                {latest.lines} {latest.lines === 1 ? "line" : "lines"}
              </span>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              <span>{formatBytes(latest.bytes)}</span>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              <span>
                {latest.beliefCount} {latest.beliefCount === 1 ? "Belief" : "Beliefs"}
              </span>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              <span>
                Updated <RelativeTime value={latest.addedAt} compact inButton />
              </span>
              {latest.maintenance && (
                <>
                  <span aria-hidden="true" className="opacity-55">
                    ·
                  </span>
                  <span className={latest.maintenance === "done" ? "text-green" : "text-purple"}>
                    {latest.maintenance === "done" ? "Guidance check done" : "Guidance check pending"}
                  </span>
                </>
              )}
            </span>
          </span>
        </button>

        {/* Actions strictly driven by allowedActions (never delete) */}
        <div className="flex flex-wrap items-center gap-3">
          {canSetGuidance && (
            <div className="inline-flex items-center gap-2 text-xs font-medium text-secondary-text">
              <span>Guidance</span>
              <Switch
                checked={doc.guidance}
                disabled={setGuidanceMutation.isPending}
                onCheckedChange={handleToggleGuidance}
                label={`Toggle team guidance for ${doc.name}`}
              />
            </div>
          )}
          {canAddVersion && (
            <Button size="sm" variant="outline" onClick={() => onAddVersion(doc.name)}>
              <Upload aria-hidden="true" className="size-3.5" />
              <span>Add version</span>
            </Button>
          )}
        </div>
      </div>

      {latest.processing.failure && (
        <div role="alert" className="flex items-start gap-2 rounded-[8px] border border-destructive/25 bg-red-bg px-3 py-2 text-xs text-destructive">
          <AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
          <span className="flex-1">{latest.processing.failure.message}</span>
          <button
            type="button"
            onClick={() => onInspectVersion({ document: doc.name, version: latest.version })}
            className="cursor-pointer font-semibold underline"
          >
            Inspect
          </button>
        </div>
      )}

      {setGuidanceMutation.error && <ApiErrorBanner error={setGuidanceMutation.error} />}

      {/* Version pills */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-hairline-subtle pt-2.5">
        <span className="text-[11px] font-medium text-muted-foreground">Versions:</span>
        {doc.versions.map(ver => (
          <button
            key={ver.version}
            type="button"
            onClick={() => onInspectVersion({ document: doc.name, version: ver.version })}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[5px] border border-hairline bg-inset px-2 py-0.5 text-xs text-secondary-text transition-colors hover:border-hairline-strong hover:text-foreground"
          >
            <span className="font-mono text-[11px] font-semibold">v{ver.version}</span>
            <span className="text-[11px] text-muted-foreground">{PROCESSING_REASON_LABELS[ver.status.reason]}</span>
          </button>
        ))}
      </div>
    </article>
  )
}

export function DocumentsPanel({ canManageSources, capabilities }: { canManageSources: boolean; capabilities?: IntakeCapabilities["documents"] }) {
  const listQuery = useApiQuery("listDocuments")
  const [uploadState, setUploadState] = useState<{ open: boolean; targetDocument: string | null }>({ open: false, targetDocument: null })
  const [inspectTarget, setInspectTarget] = useState<{ document: string; version: number } | null>(null)

  const documents = listQuery.data?.documents ?? []
  const existingNames = new Set(documents.map(doc => doc.name))

  return (
    <div className="flex flex-col gap-4">
      {/* Capabilities & Add action */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-muted-foreground">
          {capabilities ? (
            <span>
              Accepts {capabilities.formats.flatMap(item => item.extensions).join(", ")} in {capabilities.encoding}, up to{" "}
              <strong>{formatBytes(capabilities.maxBytes)}</strong>. Admitted versions stay permanently as traceable evidence.
            </span>
          ) : (
            <span>Upload UTF-8 Markdown or plain text documents as workspace evidence or team guidance.</span>
          )}
        </div>

        {canManageSources && (
          <Button size="sm" onClick={() => setUploadState({ open: true, targetDocument: null })}>
            <Upload aria-hidden="true" className="size-3.5" />
            <span>Add document</span>
          </Button>
        )}
      </div>

      {listQuery.error && <ApiErrorBanner error={listQuery.error} onRetry={() => void listQuery.refetch()} />}

      {listQuery.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>Loading team documents...</span>
        </div>
      ) : documents.length > 0 ? (
        <div className="flex flex-col gap-3">
          {documents.map(doc => (
            <DocumentCard
              key={doc.name}
              doc={doc}
              onInspectVersion={setInspectTarget}
              onAddVersion={docName => setUploadState({ open: true, targetDocument: docName })}
            />
          ))}
        </div>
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

      <DocumentVersionDrawer target={inspectTarget} allDocuments={documents} onSelectVersion={setInspectTarget} onClose={() => setInspectTarget(null)} />
    </div>
  )
}
