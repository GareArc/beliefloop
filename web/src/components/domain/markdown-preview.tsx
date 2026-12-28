import { isValidElement, type ReactNode } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { CodeFilePreview } from "@/components/domain/code-file-preview"
import { extractFenceLanguage } from "@/components/domain/code-preview-utils"
import { cn } from "@/lib/utils"

function flattenText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(flattenText).join("")
  return ""
}

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mb-2.5 border-b border-hairline-subtle pb-1.5 text-base font-semibold tracking-tight text-foreground first:mt-0">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-4 mb-2 border-b border-hairline-subtle pb-1 text-[0.9375rem] font-semibold tracking-tight text-foreground first:mt-0">{children}</h2>
  ),
  h3: ({ children }) => <h3 className="mt-3.5 mb-1.5 text-sm font-semibold text-foreground first:mt-0">{children}</h3>,
  h4: ({ children }) => <h4 className="mt-3 mb-1 text-[0.8125rem] font-semibold text-foreground first:mt-0">{children}</h4>,
  h5: ({ children }) => <h5 className="mt-2.5 mb-1 text-xs font-semibold text-foreground first:mt-0">{children}</h5>,
  h6: ({ children }) => <h6 className="mt-2.5 mb-1 text-xs font-medium text-muted-foreground first:mt-0">{children}</h6>,
  p: ({ children }) => <p className="my-2 text-[0.84375rem] leading-6 text-secondary-text first:mt-0 last:mb-0">{children}</p>,
  ul: ({ className, children }) => (
    <ul
      className={cn(
        "my-2 space-y-1 text-[0.84375rem] leading-6 text-secondary-text first:mt-0 last:mb-0",
        className?.includes("contains-task-list") ? "list-none pl-1" : "list-disc pl-5",
      )}
    >
      {children}
    </ul>
  ),
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5 text-[0.84375rem] leading-6 text-secondary-text first:mt-0 last:mb-0">{children}</ol>,
  li: ({ children }) => <li className="pl-0.5 [&>p]:my-1">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 border-l-2 border-purple/50 bg-inset/70 py-1.5 pr-3 pl-3 text-[0.84375rem] text-secondary-text [&>p]:my-1 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-3.5 border-hairline-subtle" />,
  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => <del className="text-muted-foreground line-through">{children}</del>,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium text-purple underline decoration-purple/40 underline-offset-2 transition-colors hover:decoration-purple"
    >
      {children}
    </a>
  ),
  code: ({ children }) => (
    <code className="rounded-[4px] border border-hairline-subtle bg-inset px-1.5 py-0.5 font-mono text-[0.8125em] text-foreground">{children}</code>
  ),
  pre: ({ children }) => {
    if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
      const lang = extractFenceLanguage(children.props.className)
      const code = flattenText(children.props.children)
      return <CodeFilePreview name={lang ? `snippet.${lang}` : "snippet.txt"} contents={code} lang={lang} className="my-2.5 first:mt-0 last:mb-0" />
    }
    return <pre className="my-2.5 overflow-x-auto rounded-[8px] border border-hairline-subtle bg-inset p-3 font-mono text-xs text-foreground">{children}</pre>
  },
  table: ({ children }) => (
    <div className="my-2.5 overflow-x-auto rounded-[6px] border border-hairline-subtle first:mt-0 last:mb-0">
      <table className="w-full border-collapse text-left text-xs">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-inset text-foreground">{children}</thead>,
  tr: ({ children }) => <tr className="border-b border-hairline-subtle last:border-b-0">{children}</tr>,
  th: ({ children }) => <th className="px-2.5 py-1.5 font-semibold text-foreground">{children}</th>,
  td: ({ children }) => <td className="px-2.5 py-1.5 text-secondary-text">{children}</td>,
  input: ({ type, checked }) => {
    if (type === "checkbox") {
      return <input type="checkbox" checked={Boolean(checked)} readOnly disabled className="mr-1.5 align-middle accent-[var(--primary)]" />
    }
    return null
  },
  img: ({ src, alt }) => <img src={src} alt={alt ?? ""} className="my-2 max-w-full rounded-[6px] border border-hairline-subtle" loading="lazy" />,
}

export function MarkdownPreview({ contents, className }: { contents: string; className?: string }) {
  return (
    <div className={cn("rounded-[8px] border border-hairline-subtle bg-background px-4 py-3.5 break-words", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
        {contents}
      </ReactMarkdown>
    </div>
  )
}
