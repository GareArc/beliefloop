import type { Id, JsonValue, Timestamp } from "@beliefloop/contracts"

// Who asked for a change: a member with a session, an operator at the command line of the server, or the server itself.
export type SettingsActor = { kind: "member"; memberId: Id } | { kind: "operator" } | { kind: "server" }
export type SettingsAction = "imported" | "updated" | "reset" | "activated"
export type SettingsOutcome = "applied" | "conflict" | "refused"

export type StoredSettings = {
  area: string
  // Counts from 1.
  version: number
  values: JsonValue
  // Sealed. The key is not in the database.
  secrets: Record<string, string>
  // Whether this version was taken over from the environment.
  isImported: boolean
  updatedAt: Timestamp
  updatedBy: SettingsActor
}

// `keys` are names and never values. `version` is what the change made, or null if it changed nothing. `correlationId` is the
// same for everything that one request did.
export type SettingsRecord = { area: string; at: Timestamp; actor: SettingsActor; action: SettingsAction; outcome: SettingsOutcome; version: number | null; keys: string[]; correlationId: Id | null }

export type SettingsWrite = {
  // The version that this replaces. 0 for the first one.
  expectedVersion: number
  next: StoredSettings
  record: SettingsRecord
}

export interface SettingsStore {
  read(area: string): Promise<StoredSettings | null>
  list(): Promise<StoredSettings[]>
  // Stores the next version and its record in one step, and returns true. False if another version stands there meanwhile:
  // then only a record of the conflict is stored.
  write(write: SettingsWrite): Promise<boolean>
  record(record: SettingsRecord): Promise<void>
  // The last ones first.
  records(query: { area?: string; limit: number; offset: number }): Promise<{ items: (SettingsRecord & { id: Id })[]; total: number }>
}

// Encrypts and authenticates one secret with a key from outside of the database. `place` is part of the protection, so a
// sealed text that somebody moves to another setting cannot be opened there.
export interface SecretVault {
  close(place: string, text: string): string
  // Null if another key closed it, or if it was changed or moved.
  open(place: string, sealed: string): string | null
}
