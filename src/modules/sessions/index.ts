import type { Id, Timestamp } from "../../../contracts"
import type { Clock } from "../../shared/clock"
import type { AuditRecord } from "../audit"

// Server-side sessions. The browser holds a random token, and the database holds only a keyed hash of it, so neither a
// dump nor a log can be used to sign in.
export type ActiveSession = { memberId: Id; expiresAt: Timestamp }

export type Sessions = {
  // A session that is not stored yet, for an owner who stores it together with other records. The token is for the cookie.
  issue(memberId: Id): { token: string; session: StoredSession }
  // Returns the token for the cookie. It is shown once and never stored. Null if there is no active account, and then
  // `signedIn` is not recorded either.
  start(memberId: Id, signedIn: AuditRecord): Promise<{ token: string; expiresAt: Timestamp } | null>
  // Null if the token is unknown, ended or expired. It says nothing about the account, which the caller reads.
  find(token: string): Promise<ActiveSession | null>
  // Does nothing if there is no such session.
  end(token: string): Promise<void>
  // Ends the sessions of every account whose address is not of this domain, for good. Returns how many.
  endOutside(domain: string): Promise<number>
}

export type StoredSession = ActiveSession & { id: string; createdAt: Timestamp }

export interface SessionStore {
  // Stores it only while the account is active, in one step, so that disabling the account at the same moment leaves no
  // session behind. Returns whether it did. The record of the sign-in stands or falls with it, and gets the public ID of the
  // session as `sessionId`.
  add(session: StoredSession, signedIn: AuditRecord): Promise<boolean>
  find(id: string): Promise<ActiveSession | null>
  remove(id: string): Promise<void>
  removeExpired(now: Timestamp): Promise<void>
  removeOutside(domain: string): Promise<number>
}

export interface SessionTokens {
  // Random, with at least 256 bits.
  create(): string
  // A keyed hash. Under another key every earlier session is unknown.
  idOf(token: string): string
}

// Fixed from the sign-in on. Using a session does not prolong it.
export const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60_000

export function createSessions({ store, tokens, clock }: { store: SessionStore; tokens: SessionTokens; clock: Clock }): Sessions {
  function issue(memberId: Id) {
    const [now, token] = [clock.now(), tokens.create()]
    const expiresAt = new Date(now.getTime() + SESSION_LIFETIME_MS).toISOString()
    return { token, session: { id: tokens.idOf(token), memberId, createdAt: now.toISOString(), expiresAt } }
  }

  return {
    issue,

    async start(memberId, signedIn) {
      // In passing, because an expired row is harmless: `find` refuses it.
      await store.removeExpired(clock.now().toISOString())
      const { token, session } = issue(memberId)
      return (await store.add(session, signedIn)) ? { token, expiresAt: session.expiresAt } : null
    },

    async find(token) {
      const session = await store.find(tokens.idOf(token))
      return session && Date.parse(session.expiresAt) > clock.now().getTime() ? session : null
    },

    end: token => store.remove(tokens.idOf(token)),
    endOutside: domain => store.removeOutside(domain),
  }
}
