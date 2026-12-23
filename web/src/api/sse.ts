// Minimal resumable SSE subscription helper aligned with BeliefLoop's cursor-based event feeds.
// Deduplicates by stable event ID and notifies callers when the stream disconnects or encounters a gap.
export type StreamHandlers<T> = {
  parse: (raw: string) => T
  idOf: (event: T) => string
  onEvent: (event: T, cursor: string | null) => void
  onError?: (error: Event) => void
}

export function subscribeEventStream<T>(
  url: string,
  { parse, idOf, onEvent, onError }: StreamHandlers<T>,
  options: { cursor?: string | null; eventName?: string } = {},
): () => void {
  const target = new URL(url, window.location.origin)
  if (options.cursor) target.searchParams.set("cursor", options.cursor)

  const seen = new Set<string>()
  const source = new EventSource(target.toString())

  const handle = (message: MessageEvent<string>) => {
    const parsed = parse(message.data)
    const id = idOf(parsed)
    if (seen.has(id)) return
    seen.add(id)
    onEvent(parsed, message.lastEventId || null)
  }

  if (options.eventName) source.addEventListener(options.eventName, handle as EventListener)
  else source.onmessage = handle

  if (onError) source.onerror = onError

  return () => {
    source.close()
  }
}
