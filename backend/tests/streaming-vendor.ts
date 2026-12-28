// SIMULATED vendor of the model that streams its answer as server-sent events, like the providers that speak the protocol of
// OpenAI. It never reasons.

// A piece of text, a whole chunk, a line that is no JSON, or something to wait for before the next one.
export type Piece = string | { raw: string } | Record<string, unknown> | (() => Promise<unknown>)
export type StreamEnd = {
  reason?: string
  usage?: object
  // - cut: the connection is lost.
  // - silent: the answer ends without a reason.
  end?: "cut" | "silent"
  // The client went away.
  onLeave?: () => void
}

export function streamed(pieces: Piece[], { reason = "stop", usage, end, onLeave }: StreamEnd): () => Response {
  return () => {
    const encoder = new TextEncoder()
    const chunk = (content: object) => `data: ${JSON.stringify({ id: "chat-1", object: "chat.completion.chunk", created: 1, model: "served", ...content })}\n\n`
    const lines = async function* () {
      for (const piece of pieces) {
        if (typeof piece === "function") await piece()
        else if (typeof piece === "string") yield chunk({ choices: [{ index: 0, delta: { role: "assistant", content: piece }, finish_reason: null }] })
        else yield "raw" in piece ? `data: ${piece.raw}\n\n` : chunk(piece)
      }
      if (end === "cut") {
        // So that what was written before is on its way.
        await Bun.sleep(20)
        throw new Error("The connection is lost")
      }
      if (end !== "silent") yield chunk({ choices: [{ index: 0, delta: {}, finish_reason: reason }] })
      if (usage) yield chunk({ choices: [], usage })
      yield "data: [DONE]\n\n"
    }
    const iterator = lines()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await iterator.next()
          if (done) controller.close()
          else controller.enqueue(encoder.encode(value))
        } catch (error) {
          controller.error(error)
        }
      },
      cancel: () => onLeave?.(),
    })
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } })
  }
}
