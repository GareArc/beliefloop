import { ApiErrorCode } from "@beliefloop/contracts/http"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { AlertTriangle, ChevronRight, RefreshCw } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { authSetup, hasCode } from "@/api/client"
import { useApiQuery } from "@/api/hooks"
import { Brand } from "@/components/domain/brand"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { AUTH_SETUP_STATUS_KEY } from "@/features/auth/first-setup-page"
import { parseSignInError } from "@/features/auth/setup-helpers"
import { SignInPage } from "@/features/auth/sign-in-page"
import { useI18n } from "@/i18n"

function ServiceUnavailableView({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useI18n()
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
            <h1 className="text-base font-semibold text-foreground">{t("serviceUnavailable.title")}</h1>
            <p className="text-xs text-muted-foreground">{t("serviceUnavailable.subtitle")}</p>
          </div>
        </div>

        <p className="text-sm leading-relaxed text-secondary-text">{message}</p>

        <p className="text-xs leading-relaxed text-muted-foreground">{t("serviceUnavailable.sessionPreserved")}</p>

        <Collapsible className="rounded-[8px] border border-hairline-subtle bg-inset px-3 py-2 text-xs text-muted-foreground">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-secondary-text hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] [&[data-state=open]>svg]:rotate-90"
            >
              <ChevronRight aria-hidden="true" className="size-3.5 transition-transform duration-150" />
              <span>{t("serviceUnavailable.operatorTitle")}</span>
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className="mt-2 border-t border-hairline-subtle pt-2 leading-relaxed">{t("serviceUnavailable.operatorHint")}</p>
          </CollapsibleContent>
        </Collapsible>

        <div className="flex items-center justify-end">
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw aria-hidden="true" className="size-3.5" />
            {t("common.retry")}
          </Button>
        </div>
      </section>
    </div>
  )
}

export function AuthGate({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const setupStatus = useQuery({
    queryKey: AUTH_SETUP_STATUS_KEY,
    queryFn: ({ signal }) => authSetup.getStatus({ signal }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  })

  const needsSetup = setupStatus.data?.initialized === false
  const session = useApiQuery("getSession", undefined, { enabled: setupStatus.data?.initialized === true })
  const [expiredAt, setExpiredAt] = useState<number | null>(null)

  useEffect(() => {
    if (!needsSetup) return
    const signInError = typeof window !== "undefined" ? parseSignInError(window.location.search) : null
    void navigate({
      to: "/setup",
      search: signInError ? { signInError } : {},
      replace: true,
    })
  }, [navigate, needsSetup])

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

  if (hasCode(setupStatus.error, ApiErrorCode.Unavailable)) {
    return <ServiceUnavailableView message={setupStatus.error.message} onRetry={() => void setupStatus.refetch()} />
  }

  if (setupStatus.error && !setupStatus.data) {
    return <ServiceUnavailableView message={setupStatus.error.message} onRetry={() => void setupStatus.refetch()} />
  }

  if (!setupStatus.data || needsSetup) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
        <Brand width={44} height={33} grayscale surface="var(--background)" />
        <p className="text-xs">{t("common.loadingWorkspace")}</p>
      </div>
    )
  }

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
        <p className="text-xs">{t("common.loadingWorkspace")}</p>
      </div>
    )
  }

  return <>{children}</>
}
