import type { Id, Timestamp } from "@beliefloop/contracts"
import type { AuditRecord } from "../audit"
import type { AccountsInTurn } from "../members"
import type { StoredSession } from "../sessions"
import type { SettingsWrite } from "../settings"

// - bootstrap: the first setup of an installation.
// - recovery: an operator replaces a sign-in that lets nobody in any more.
// - replacement: an Admin replaces the present one.
export const ChangePurpose = { Bootstrap: "bootstrap", Recovery: "recovery", Replacement: "replacement" } as const
export type ChangePurpose = (typeof ChangePurpose)[keyof typeof ChangePurpose]
export type ChangeOutcome = "activated" | "superseded" | "cancelled"

export type StoredChange = {
  id: Id
  purpose: ChangePurpose
  createdAt: Timestamp
  // The Admin of a replacement. Null for the two that begin at the command line.
  createdBy: Id | null
  // Keyed hashes. The code admits one browser, which then holds the claim.
  codeHash: string | null
  codeExpiresAt: Timestamp | null
  claimHash: string | null
  expiresAt: Timestamp
  // Sealed.
  candidate: string | null
}

// An open change is one that has neither ended nor expired. Nothing here returns another one.
export interface ChangeStore {
  // Adds it, and ends every open one of these purposes as superseded.
  begin(change: StoredChange, supersedes: ChangePurpose[]): Promise<void>
  // Binds the change with this code to a claim, at most once. Null if there is no such code, or if it was used or is over.
  // What `redeemed` returns is recorded together with it.
  redeem(codeHash: string, claimHash: string, now: Timestamp, redeemed: (purpose: ChangePurpose) => AuditRecord): Promise<StoredChange | null>
  find(by: { id: Id } | { claimHash: string } | { purpose: ChangePurpose }, now: Timestamp): Promise<StoredChange | null>
  // False if it is not open any more.
  stage(id: Id, candidate: string, now: Timestamp): Promise<boolean>
  cancel(purpose: ChangePurpose, now: Timestamp): Promise<void>
}

// The steps that put another sign-in in use, all in one transaction. Activations, sign-ins and changes of accounts take
// turns, so each step sees what the earlier ones left.
export type ActivationSteps = {
  accounts: AccountsInTurn
  // Whether the change is open with exactly this candidate. If it is, it stays so until the commit.
  isOpen(change: Pick<StoredChange, "id" | "candidate">, now: Timestamp): Promise<boolean>
  // False if the settings have another version by now.
  writeSettings(write: SettingsWrite): Promise<boolean>
  // Ends this one as activated and every other open one as superseded.
  finish(id: Id, now: Timestamp): Promise<void>
  // As in `SessionStore.add`.
  addSession(session: StoredSession, signedIn: AuditRecord): Promise<boolean>
  endSessionsOutside(domain: string): Promise<number>
}
export type Activate = <T>(work: (steps: ActivationSteps) => Promise<T>) => Promise<T>

export interface SetupTokens {
  // Random, with at least 256 bits, so that nobody guesses one.
  create(): string
  // A keyed hash. The database holds nothing else, and comparing hashes tells nobody how close a guess was.
  idOf(token: string): string
}
