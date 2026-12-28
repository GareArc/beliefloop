import type { Id, Timestamp } from "@beliefloop/contracts"
import type { Clock } from "../../shared/clock"
import type { AuditRecord } from "../audit"

// Server-side sessions. The browser holds a random token, and the database holds only a keyed hash of it, so neither a
// dump nor a log can be used to sign in.
// `publicId` names the session to its member. It is random, and nobody signs in with it.
export type ActiveSession = { memberId: Id; publicId: Id; expiresAt: Timestamp }
export type OwnSession = Pick<StoredSession, "publicId" | "createdAt" | "expiresAt">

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
  // The sessions of one member that still open something: `current` first, then the latest.
  listOf(memberId: Id, page: SessionPage): Promise<{ items: OwnSession[]; total: number }>
  // False if the member has no such session now.
  endOf(memberId: Id, publicId: Id): Promise<boolean>
  // Ends every session of the member but this one. Returns how many still opened something.
  endOthers(memberId: Id, publicId: Id): Promise<number>
  // Ends the sessions of every account whose address is not of this domain, for good. Returns how many.
  endOutside(domain: string): Promise<number>
}

export type StoredSession = ActiveSession & { id: string; createdAt: Timestamp }

export type SessionPage = { current: Id; limit: number; offset: number }

export interface SessionStore {
  // Stores it only while the account is active, in one step, so that disabling the account at the same moment leaves no
  // session behind. Returns whether it did. The record of the sign-in stands or falls with it, and gets the public ID of the
  // session as `sessionId`.
  add(session: StoredSession, signedIn: AuditRecord): Promise<boolean>
  find(id: string): Promise<ActiveSession | null>
  remove(id: string): Promise<void>
  removeExpired(now: Timestamp): Promise<void>
  removeOutside(domain: string): Promise<number>
  // Those of the member that end after `now`.
  listOf(memberId: Id, now: Timestamp, page: SessionPage): Promise<{ items: OwnSession[]; total: number }>
  removeOf(memberId: Id, publicId: Id): Promise<boolean>
  // Returns when each of them would have ended.
  removeOthers(memberId: Id, publicId: Id): Promise<Timestamp[]>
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
    return { token, session: { id: tokens.idOf(token), publicId: crypto.randomUUID(), memberId, createdAt: now.toISOString(), expiresAt } }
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
    listOf: (memberId, page) => store.listOf(memberId, clock.now().toISOString(), page),
    endOf: (memberId, publicId) => store.removeOf(memberId, publicId),
    async endOthers(memberId, publicId) {
      const now = clock.now().getTime()
      return (await store.removeOthers(memberId, publicId)).filter(expiresAt => Date.parse(expiresAt) > now).length
    },
    endOutside: domain => store.removeOutside(domain),
  }
}
