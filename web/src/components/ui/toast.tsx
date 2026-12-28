import { ArrowRight, CheckCheck, X } from "lucide-react"
import { useEffect } from "react"
import { useUiStore } from "@/store/ui"

export function ToastViewport() {
  const toast = useUiStore(state => state.toast)
  const dismissToast = useUiStore(state => state.dismissToast)

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => dismissToast(), 6000)
    return () => window.clearTimeout(timer)
  }, [toast, dismissToast])

  if (!toast) return null

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-6 left-1/2 z-100 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-3 rounded-[10px] bg-foreground py-2 pr-2.5 pl-4 text-[0.8125rem] text-background shadow-[var(--shadow-strong)] animate-[bl-appear_var(--motion)_ease-out]"
    >
      <CheckCheck aria-hidden="true" className="size-4 flex-none" strokeWidth={1.8} />
      <span className="min-w-0 break-words">{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            const fn = toast.action?.onClick
            dismissToast()
            fn?.()
          }}
          className="inline-flex flex-none cursor-pointer items-center gap-1 whitespace-nowrap font-semibold text-inherit underline-offset-2 hover:underline"
        >
          <span>{toast.action.label}</span>
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={dismissToast}
        className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-[5px] text-inherit/80 hover:bg-white/15 hover:text-inherit"
      >
        <X aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  )
}
