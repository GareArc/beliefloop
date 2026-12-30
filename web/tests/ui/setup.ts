// oxlint-disable-next-line import/no-unassigned-import -- registers custom DOM matchers on Vitest expect
import "@testing-library/jest-dom/vitest"
import { cleanup } from "@testing-library/react"
import { afterEach } from "vitest"
import { useViewerStore } from "@/api/viewer"
import { useUiStore } from "@/store/ui"

// Lightweight jsdom polyfills required by Radix UI primitives.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

if (typeof window !== "undefined") {
  if (typeof window.matchMedia !== "function") {
    window.matchMedia = (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    })
  }
  window.scrollTo = () => {}
}

if (typeof Element !== "undefined") {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
}

afterEach(() => {
  cleanup()
  useUiStore.setState({
    theme: "light",
    locale: null,
    timeZone: null,
    sidebarCollapsed: false,
    mobileNavOpen: false,
    setupBannerDismissed: false,
    inspectStack: [],
    activeModal: null,
    toast: null,
  })
  useViewerStore.setState({ memberId: null })
  localStorage.clear()
  sessionStorage.clear()
  delete document.documentElement.dataset.theme
  document.documentElement.lang = ""
  window.history.replaceState({}, "", "/")
})

// jsdom has no constructable style sheets, which the document viewer fills. Nothing here looks at styles.
CSSStyleSheet.prototype.replaceSync ??= () => {}
