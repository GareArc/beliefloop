import { ApiErrorCode } from "@beliefloop/contracts/http"
import { useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, ChevronRight, RefreshCw } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { hasCode } from "@/api/client"
import { useApiQuery } from "@/api/hooks"
import { Brand } from "@/components/domain/brand"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { SignInPage } from "@/features/auth/sign-in-page"

function ServiceUnavailableView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center bg-background px-6 py-12">
      <section
        role="alert"
        className="flex w-full max-w-[460px] flex-col gap-5 rounded-[var(--radius-panel)] border border-hairline bg-card p-8 shadow-[var(--shadow-float)]"
      >
        <div className="flex items-center gap-3">
          <span className="flex size-10 flex-none items-center justify-center rounded-[10px] bg-difference-soft text-warning">
            <AlertTriangle aria-hidden="true" className="size-5" />
          </span>
          <div>
            <h1 className="text-base font-semibold text-foreground">Service unavailable</h1>
            <p className="text-xs text-muted-foreground">The workspace server cannot handle requests right now.</p>
          </div>
        </div>

        <p className="text-sm leading-relaxed text-secondary-text">{message}</p>

        <p className="text-xs leading-relaxed text-muted-foreground">
          Your sign-in session has not been cleared. Try again shortly or contact your administrator.
        </p>

        <Collapsible className="rounded-[8px] border border-hairline-subtle bg-inset px-3 py-2 text-xs text-muted-foreground">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-secondary-text hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] [&[data-state=open]>svg]:rotate-90"
            >
              <ChevronRight aria-hidden="true" className="size-3.5 transition-transform duration-150" />
              <span>For server operators</span>
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className="mt-2 border-t border-hairline-subtle pt-2 leading-relaxed">
              Inspect <code className="font-mono text-foreground">/readyz</code> and the server logs to verify sign-in and database dependencies (HTTP 503).
            </p>
          </CollapsibleContent>
        </Collapsible>

        <div className="flex items-center justify-end">
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw aria-hidden="true" className="size-3.5" />
            Check again
          </Button>
        </div>
      </section>
    </div>
  )
}

export function AuthGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const session = useApiQuery("getSession")
  const [expiredAt, setExpiredAt] = useState<number | null>(null)

  // Drop cached data and show sign-in if any other operation answers 401 unauthenticated.
  useEffect(() => {
    const handleUnauthenticated = (error: unknown) => {
      if (!hasCode(error, ApiErrorCode.Unauthenticated)) return
      setExpiredAt(Date.now())
      queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] === "api" && queryKey[2] !== "getSession" })
      void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === "api" && queryKey[2] === "getSession" })
    }

    const unsubQueries = queryClient.getQueryCache().subscribe(event => {
      if (event.type === "updated" && event.query.state.status === "error") {
        if (event.query.queryKey[2] !== "getSession") {
          handleUnauthenticated(event.query.state.error)
        }
      }
    })
    const unsubMutations = queryClient.getMutationCache().subscribe(event => {
      if (event.type === "updated" && event.mutation.state.status === "error") {
        handleUnauthenticated(event.mutation.state.error)
      }
    })

    return () => {
      unsubQueries()
      unsubMutations()
    }
  }, [queryClient])

  const sessionExpired = expiredAt !== null && (!session.data || session.dataUpdatedAt <= expiredAt)

  // 503 unavailable must NEVER redirect to sign-in.
  if (hasCode(session.error, ApiErrorCode.Unavailable)) {
    return <ServiceUnavailableView message={session.error.message} onRetry={() => void session.refetch()} />
  }

  if (hasCode(session.error, ApiErrorCode.Unauthenticated) || sessionExpired) {
    return <SignInPage sessionExpired={sessionExpired} />
  }

  if (session.error && !session.data) {
    return <ServiceUnavailableView message={session.error.message} onRetry={() => void session.refetch()} />
  }

  if (!session.data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
        <Brand width={44} height={33} grayscale surface="var(--background)" />
        <p className="text-xs">Loading workspace…</p>
      </div>
    )
  }

  return <>{children}</>
}
