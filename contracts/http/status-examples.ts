import type { Examples } from "./examples"
import type { STATUS_OPERATIONS } from "./status"

export const STATUS_EXAMPLES: Pick<Examples, keyof typeof STATUS_OPERATIONS> = {
  getStatus: { response: { pollSeconds: 10, serverTime: "2026-12-20T09:29:00.000Z" } },
}
