import { z } from "zod"
import { Id, Timestamp } from "../primitives"
import { SignInError } from "./auth"
import { ApiErrorCode, HttpMethod, operation, pageOf, pageQuery } from "./operation"

// Where the member is signed in, and the own sign-ins so far. Owner: Identity and access.
//
// - Everything belongs to the member of the session. Nobody sees or ends the sessions of somebody else here. An Admin ends
//   all of them by disabling the account.
// - The ID of a session names it and opens nothing. It is random and has nothing to do with the cookie.
// - A session ends at once: the next request with it is `unauthenticated`, at every process of the server.
// - No device, address or place is recorded, so none is told.

const sessionId = Id.describe("Names the session. It is no credential")

export const MemberSession = z.strictObject({
  id: sessionId,
  startedAt: Timestamp,
  expiresAt: Timestamp.describe("Fixed at the sign-in. Using a session does not prolong it"),
  isCurrent: z.boolean().describe("The one that this request came with"),
})
export type MemberSession = z.infer<typeof MemberSession>

export const SignInRecord = z.strictObject({
  at: Timestamp,
  outcome: z.enum(["applied", "refused"]),
  reason: z.enum(SignInError).nullable().describe("Why it was refused. Null if it worked"),
  sessionId: sessionId.nullable().describe("The session that it started, which can have ended since. Null if none is recorded"),
})
export type SignInRecord = z.infer<typeof SignInRecord>

export const SESSION_OPERATIONS = {
  listSessions: operation({
    method: HttpMethod.Get,
    path: "/api/me/sessions",
    summary: "Where the member is signed in now: the present session first, then the latest. A simulated member has no session, and the list is empty",
    query: pageQuery,
    response: pageOf(MemberSession),
  }),
  endSession: operation({
    method: HttpMethod.Delete,
    path: "/api/me/sessions/:sessionId",
    summary:
      "Ends one of the own sessions. Again, it changes nothing and answers the same as long as a recorded sign-in names the session. Anything else is `not_found`, also a session of somebody else. Ending the present one signs out. `unsupported` for a simulated member",
    errors: [ApiErrorCode.Unsupported],
    params: { sessionId: Id },
    body: z.strictObject({}),
    response: z.strictObject({ ended: Id }),
  }),
  endOtherSessions: operation({
    method: HttpMethod.Post,
    path: "/api/me/sessions/end-others",
    summary: "Ends every own session but the present one, which stays signed in. Again, it changes nothing. `unsupported` for a simulated member",
    errors: [ApiErrorCode.Unsupported],
    body: z.strictObject({}),
    response: z.strictObject({ ended: z.int().nonnegative().describe("How many this request ended") }),
  }),
  listSignIns: operation({
    method: HttpMethod.Get,
    path: "/api/me/sign-ins",
    summary: "The recorded sign-ins to the own account, the last first, with those that were refused. One before the record began is missing. Empty for a simulated member",
    query: pageQuery,
    response: pageOf(SignInRecord),
  }),
}
