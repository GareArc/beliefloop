import { AlertCircle, ArrowRight, CheckCheck, X } from "lucide-react"
import { Toast as RadixToast } from "radix-ui"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

export function ToastViewport() {
  const toast = useUiStore(state => state.toast)
  const dismissToast = useUiStore(state => state.dismissToast)
  const isError = toast?.tone === "error"

  return (
    <RadixToast.Provider duration={isError ? 8000 : 5000} swipeDirection="down">
      {toast && (
        <RadixToast.Root
          key={toast.id}
          open
          onOpenChange={open => {
            if (!open) dismissToast()
          }}
          className={cn(
            "flex max-w-full items-center gap-3 rounded-[10px] py-2 pr-2.5 pl-4 text-[0.8125rem] shadow-[var(--shadow-strong)] outline-none animate-[bl-appear_var(--motion)_ease-out] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
            isError ? "bg-destructive text-destructive-foreground" : "bg-foreground text-background",
          )}
        >
          {isError ? (
            <AlertCircle aria-hidden="true" className="size-4 flex-none" strokeWidth={1.8} />
          ) : (
            <CheckCheck aria-hidden="true" className="size-4 flex-none" strokeWidth={1.8} />
          )}
          <RadixToast.Title className="min-w-0 break-words">{toast.message}</RadixToast.Title>
          {toast.action && (
            <RadixToast.Action asChild altText={toast.action.label}>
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
            </RadixToast.Action>
          )}
          <RadixToast.Close
            aria-label="Dismiss notification"
            className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-[5px] text-inherit/80 hover:bg-white/15 hover:text-inherit"
          >
            <X aria-hidden="true" className="size-3.5" />
          </RadixToast.Close>
        </RadixToast.Root>
      )}
      <RadixToast.Viewport className="fixed bottom-6 left-1/2 z-140 flex max-w-[calc(100%-24px)] -translate-x-1/2 flex-col items-center gap-2 outline-none" />
    </RadixToast.Provider>
  )
}
