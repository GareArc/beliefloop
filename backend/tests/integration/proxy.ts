import { connect, createServer, type Socket } from "node:net"
import { once } from "node:events"

export const Cut = {
  Never: "never",
  // The server never sees the matching message.
  Request: "request",
  // The server acts on the matching message, but its answer is lost.
  Answer: "answer",
  // From the matching message on, nothing passes in either direction, and nobody learns that a connection closed.
  Silence: "silence",
} as const
export type Cut = (typeof Cut)[keyof typeof Cut]

// Sits between the client and PostgreSQL and breaks a real connection at a chosen message.
export async function startProxy(databaseUrl: string) {
  const target = new URL(databaseUrl)
  let fault: { cut: Cut; message: RegExp } = { cut: Cut.Never, message: /$^/ }

  const server = createServer(client => {
    const upstream = connect(Number(target.port), target.hostname)
    const breakConnection = () => [client, upstream].forEach((socket: Socket) => socket.destroy())
    let answerLost = false
    let silent = false
    client.on("data", data => {
      const matches = fault.cut !== Cut.Never && fault.message.test(data.toString("latin1"))
      if (matches && fault.cut === Cut.Request) return breakConnection()
      silent ||= matches && fault.cut === Cut.Silence
      if (silent) return
      answerLost ||= matches
      upstream.write(data)
    })
    upstream.on("data", data => {
      if (silent) return
      if (answerLost) breakConnection()
      else client.write(data)
    })
    const onClose = () => silent || breakConnection()
    for (const socket of [client, upstream]) socket.on("error", onClose).on("close", onClose)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")

  const url = new URL(databaseUrl)
  url.port = String((server.address() as { port: number }).port)
  return {
    url: url.href,
    break(cut: Cut, message: RegExp) {
      fault = { cut, message }
    },
    repair() {
      fault = { cut: Cut.Never, message: /$^/ }
    },
    stop: () => server.close(),
  }
}
