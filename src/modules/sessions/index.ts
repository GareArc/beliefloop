import type { Id, Timestamp } from "../../../contracts"

// Server-side sessions. The browser holds a random token, and the database holds only a keyed hash of it, so neither a
// dump nor a log can be used to sign in.
export type ActiveSession = { memberId: Id; expiresAt: Timestamp }

export type Sessions = {
  // Returns the token for the cookie. It is shown once and never stored.
  start(memberId: Id): Promise<{ token: string; expiresAt: Timestamp }>
  // Null if the token is unknown, ended or expired.
  find(token: string): Promise<ActiveSession | null>
  // Does nothing if there is no such session.
  end(token: string): Promise<void>
}
