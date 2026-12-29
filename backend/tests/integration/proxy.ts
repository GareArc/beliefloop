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

// PostgreSQL ends every answer with this message, and one byte about the transaction.
const READY = Buffer.from([0x5a, 0, 0, 0, 5])
const isWholeAnswer = (data: Buffer) => data.length > READY.length && data.subarray(-READY.length - 1, -1).equals(READY)

// Sits between the client and PostgreSQL and breaks a real connection at a chosen message.
export async function startProxy(databaseUrl: string) {
  const target = new URL(databaseUrl)
  let fault: { cut: Cut; message: RegExp } = { cut: Cut.Never, message: /$^/ }
  const unanswered = new Set<Socket>()

  const server = createServer(client => {
    const upstream = connect(Number(target.port), target.hostname)
    const breakConnection = () => [client, upstream].forEach((socket: Socket) => socket.destroy())
    let answerLost = false
    let silent = false
    client.on("data", data => {
      unanswered.add(client)
      const matches = fault.cut !== Cut.Never && fault.message.test(data.toString("latin1"))
      if (matches && fault.cut === Cut.Request) return breakConnection()
      silent ||= matches && fault.cut === Cut.Silence
      if (silent) return
      answerLost ||= matches
      upstream.write(data)
    })
    upstream.on("data", (data: Buffer) => {
      if (silent) return
      if (answerLost) breakConnection()
      else {
        if (isWholeAnswer(data)) unanswered.delete(client)
        client.write(data)
      }
    })
    const onClose = () => {
      unanswered.delete(client)
      return silent || breakConnection()
    }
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
    // Whether somebody waits for an answer of the database right now.
    isBusy: () => unanswered.size > 0,
    // How many connections wait for one.
    unanswered: () => unanswered.size,
    stop: () => server.close(),
  }
}
