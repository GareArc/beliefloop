import { ApiError, ApiErrorCode, type AUDIT_OPERATIONS, type Handlers } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"

const AUDIT_EVENTS = EXAMPLES.listAuditEvents.response.items

// The events of the examples with the filters and the pages of a live server. Nothing that is done here adds one.
export const fixtureAudit: Handlers<typeof AUDIT_OPERATIONS> = {
  async listAuditEvents({ query: { by, byKind, action, outcome, targetKind, target, from, to, after, limit } }) {
    const start = after === undefined ? 0 : AUDIT_EVENTS.findIndex(({ id }) => id === after) + 1
    if (after !== undefined && start === 0) throw new ApiError(ApiErrorCode.InvalidInput, "query: after names no event of this list")
    const same = (asked: string | undefined, found: string | null | undefined) => asked === undefined || asked === found
    const found = AUDIT_EVENTS.slice(start).filter(
      event =>
        same(by, event.actor.memberId) &&
        same(byKind, event.actor.kind) &&
        same(action, event.action) &&
        same(outcome, event.outcome) &&
        same(targetKind, event.target?.kind) &&
        same(target, event.target?.id) &&
        (from === undefined || event.at >= from) &&
        (to === undefined || event.at < to),
    )
    const items = found.slice(0, limit)
    return { items, limit, nextAfter: found.length > limit ? items.at(-1)!.id : null }
  },
}
