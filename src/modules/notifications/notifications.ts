import { type AdmissionResult, AdmissionStatus, type CanonicalReader, type Id, OperationError, OperationErrorCode, type OperationFailure, ReadStatus, type Timestamp } from "../../../contracts"
import type { Clock } from "../../shared/clock"
import type { Log } from "../../shared/log"
import { type InboxQuery, NoticeKind, type NotificationStore, type Occurrence, type Recipient, type StoredNotice, targetKey } from "./ports"
import { type Background, hiddenFrom, noticesOf } from "./rules"

export type NotificationsPorts = {
  store: NotificationStore
  // Every active member as they are now.
  recipients(): Promise<Recipient[]>
  // The active ones of these Topics.
  topicsOf(tagIds: Id[]): Promise<{ id: Id; name: string }[]>
  beliefs: Pick<CanonicalReader, "get">
  // Why nothing was admitted, and a failure as members may read it.
  failureOf(admission: AdmissionResult): OperationFailure | null
  shown(failure: OperationFailure): OperationFailure
  clock: Pick<Clock, "now">
  log: Log
}

export type Person = { id: Id; isAdmin: boolean }
// `canOpen` is of the moment at which it is read. The words of something that cannot be opened any more are left out, and
// only its label stays.
export type ShownNotice = StoredNotice & { canOpen: boolean }
export type Preferences = Record<NoticeKind, boolean>
export type UnreadCounts = { unread: number; byKind: Record<NoticeKind, number> }

// The personal inbox. It observes what others recorded and writes nothing but its own rows. Everything but `deliver` is
// about one person, who cannot reach the notices of another.
export type Notifications = {
  // Tells of everything that was recorded and not told yet, and returns how many occurrences that were. Several processes
  // may call it at once. One occurrence that cannot be told holds up no other one and is tried again later.
  deliver(stop?: AbortSignal): Promise<number>
  // `asOf` is right after the last notice that this person has at that moment.
  list(person: Person, query: InboxQuery): Promise<{ notices: ShownNotice[]; total: number; asOf: Timestamp }>
  count(person: Person): Promise<UnreadCounts>
  // Null if the person has no such notice. Marking again keeps the time of the first.
  mark(person: Person, id: Id, isRead: boolean): Promise<ShownNotice | null>
  // Everything that was made before this moment. Returns how many that changed. Rejects a moment in the future.
  markAll(person: Person, before: Timestamp): Promise<number>
  preferences(personId: Id): Promise<Preferences>
  setPreferences(personId: Id, change: Partial<Preferences>): Promise<Preferences>
}

// How many occurrences are read at once.
const BATCH = 100
// How long one that could not be told rests. The time doubles with each failure.
const FIRST_REST_MS = 5_000
const LONGEST_REST_MS = 10 * 60_000
const OUTAGES: ReadonlySet<OperationErrorCode> = new Set([OperationErrorCode.Unavailable, OperationErrorCode.Timeout])
// `asOf` of an inbox that never held anything.
const BEGINNING: Timestamp = "1970-01-01T00:00:00.000Z"

const kinds = Object.values(NoticeKind)
const forEachKind = <T>(valueOf: (kind: NoticeKind) => T) => Object.fromEntries(kinds.map(kind => [kind, valueOf(kind)])) as Record<NoticeKind, T>
const viewerOf = ({ id, isAdmin }: Person) => ({ personId: id, hidden: hiddenFrom(isAdmin) })
const after = (moment: Timestamp | null): Timestamp => (moment === null ? BEGINNING : new Date(Date.parse(moment) + 1).toISOString())

export function createNotifications({ store, recipients, topicsOf, beliefs, failureOf, shown, clock, log }: NotificationsPorts): Notifications {
  // The ones that this process could not tell. A restart forgets them, so each is tried again.
  const resting = new Map<string, { failures: number; until: number }>()
  const now = () => clock.now().getTime()

  function rest(key: string, error: unknown): void {
    const failures = (resting.get(key)?.failures ?? 0) + 1
    if (failures === 1) log("notification_not_delivered", { occurrence: key, code: error instanceof OperationError ? error.code : "defect" })
    resting.set(key, { failures, until: now() + Math.min(FIRST_REST_MS * 2 ** (failures - 1), LONGEST_REST_MS) })
  }

  async function beliefFrom(admission: AdmissionResult): Promise<Background["belief"]> {
    if (admission.status !== AdmissionStatus.Admitted) return null
    const { changes } = admission.commit
    const { after: ref } = changes.find(({ before }) => before === null) ?? changes[0]!
    const read = await beliefs.get(ref)
    if (read.status !== ReadStatus.Ok) throw new Error("An admitted Belief is missing")
    return { ref, subject: read.value.belief.subject }
  }

  async function backgroundOf(occurrence: Occurrence): Promise<Background> {
    const none: Background = { topics: [], belief: null, failure: null }
    if (occurrence.type === "ticket_published") {
      const { tags } = occurrence.ticket
      const active = tags.length > 0 ? await topicsOf(tags) : []
      return { ...none, topics: active.toSorted((a, b) => tags.indexOf(a.id) - tags.indexOf(b.id)) }
    }
    if (occurrence.type === "intake_failed") return { ...none, failure: shown(occurrence.failure).message }
    if (occurrence.type !== "conclusion_settled") return none
    const failure = failureOf(occurrence.admission)
    return { ...none, belief: await beliefFrom(occurrence.admission), failure: failure && shown(failure).message }
  }

  async function tell(occurrence: Occurrence): Promise<number | null> {
    const [people, background] = await Promise.all([recipients(), backgroundOf(occurrence)])
    return store.tell(occurrence, clock.now(), choices => noticesOf(occurrence, people, background, choices))
  }

  // A Topic can be opened while it is active, which its owner decides, and a member while the account is.
  async function show(notices: StoredNotice[]): Promise<ShownNotice[]> {
    const targets = notices.map(({ target }) => target)
    const topicIds = [...new Set(targets.flatMap(target => (target.type === "topic" ? [target.topicId] : [])))]
    const [existing, topics, people] = await Promise.all([store.existing(targets), topicIds.length > 0 ? topicsOf(topicIds) : [], targets.some(({ type }) => type === "member") ? recipients() : []])
    const open = new Set([...existing, ...topics.map(({ id }) => `topic:${id}`), ...people.map(({ id }) => `member:${id}`)])
    return notices.map(notice => {
      const canOpen = open.has(targetKey(notice.target))
      return { ...notice, excerpt: canOpen ? notice.excerpt : null, canOpen }
    })
  }

  const preferences = async (personId: Id): Promise<Preferences> => {
    const disabled = await store.disabledBy(personId)
    return forEachKind(kind => !disabled.includes(kind))
  }

  return {
    async deliver(stop) {
      let told = 0
      while (!stop?.aborted) {
        const except = [...resting].flatMap(([key, { until }]) => (until > now() ? [key] : []))
        const found = await store.untold({ limit: BATCH, except })
        if (found.length === 0) break
        for (const occurrence of found) {
          if (stop?.aborted) break
          try {
            if ((await tell(occurrence)) !== null) told++
            resting.delete(occurrence.key)
          } catch (error) {
            // It rests also if the database was at fault, because the database blames an outage for what it cannot explain.
            rest(occurrence.key, error)
            if (error instanceof OperationError && OUTAGES.has(error.code)) throw error
          }
        }
      }
      return told
    },

    async list(person, query) {
      const { notices, total, latest } = await store.inbox(viewerOf(person), query)
      return { notices: await show(notices), total, asOf: after(latest) }
    },

    async count(person) {
      const unread = await store.countUnread(viewerOf(person))
      const byKind = forEachKind(kind => unread[kind] ?? 0)
      return { unread: kinds.reduce((sum, kind) => sum + byKind[kind], 0), byKind }
    },

    async mark(person, id, isRead) {
      const marked = await store.setRead(viewerOf(person), id, isRead ? clock.now() : null)
      return marked && (await show([marked]))[0]!
    },

    async markAll(person, before) {
      const viewer = viewerOf(person)
      // The process that made the last one can have a clock that is ahead of this one, and `asOf` follows it.
      if (before > clock.now().toISOString() && before > after(await store.latest(viewer))) {
        throw new OperationError(OperationErrorCode.InvalidInput, "`before` is in the future")
      }
      return store.readUntil(viewer, before, clock.now())
    },

    preferences,
    async setPreferences(personId, change) {
      await store.setPreferences(personId, change)
      return preferences(personId)
    },
  }
}
