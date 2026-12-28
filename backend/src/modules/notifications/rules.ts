import { ActorKind, type ActorRef, AdmissionStatus, type BeliefRef, type Id, ReviewDelivery } from "@beliefloop/contracts"
import { type Choices, Notice, NoticeKind, type NoticeTarget, type Occurrence, type Recipient } from "./ports"

// The kinds that only an Admin may see, when they are made and whenever they are read.
const ADMIN_KINDS: readonly NoticeKind[] = [NoticeKind.IntakeFailed]
export const hiddenFrom = (isAdmin: boolean): NoticeKind[] => (isAdmin ? [] : [...ADMIN_KINDS])

// What the records beside the occurrence say about it.
export type Background = {
  // The active Topics among those of the Ticket.
  topics: { id: Id; name: string }[]
  // The Belief that a conclusion led to.
  belief: { ref: BeliefRef; subject: string } | null
  // Why it failed, as members may read it.
  failure: string | null
}

// A comment can be as long as a document, and an inbox holds many of them.
const LONGEST = 500
export function shortened(text: string): string {
  const letters = [...text]
  return letters.length > LONGEST ? `${letters.slice(0, LONGEST - 1).join("").trimEnd()}…` : text
}

const ROLE_NAMES = { admin: "Admin", member: "Member" }

export function actorOf(occurrence: Occurrence): ActorRef | null {
  switch (occurrence.type) {
    case "ticket_published":
      return occurrence.ticket.proposer
    case "commented":
      return occurrence.turn.speaker
    case "ticket_resolved":
      return occurrence.resolution.resolver
    case "role_changed":
      return { kind: ActorKind.Human, id: occurrence.changedBy }
    case "conclusion_settled":
    case "intake_failed":
      return null
  }
}

type Draft = { kind: NoticeKind; excerpt: string | null; target: NoticeTarget }

// What the occurrence can mean to this person, the most specific first. Whether they want to know stands elsewhere.
function draftsFor(occurrence: Occurrence, { id, name }: Recipient, { topics, belief, failure }: Background, choices: Choices): Draft[] {
  if (occurrence.type === "role_changed") {
    if (occurrence.memberId !== id) return []
    return [{ kind: NoticeKind.RoleChanged, excerpt: `The role is now ${ROLE_NAMES[occurrence.role]}`, target: { type: "member", memberId: id, label: name } }]
  }
  if (occurrence.type === "intake_failed") {
    const { subject } = occurrence
    const target: NoticeTarget =
      "repository" in subject
        ? { type: "pull_request", repository: subject.repository, number: subject.number, label: subject.title }
        : { type: "document", ...subject, label: subject.document }
    return [{ kind: NoticeKind.IntakeFailed, excerpt: failure, target }]
  }

  const { ticket } = occurrence
  const about = { type: "ticket" as const, ticketId: ticket.id, label: ticket.question }
  switch (occurrence.type) {
    case "ticket_published": {
      const pinned = topics.find(topic => choices.hasPinned(id, topic.id))
      return [
        ...(pinned ? [{ kind: NoticeKind.PinnedTopic, excerpt: ticket.question, target: { type: "topic" as const, topicId: pinned.id, label: pinned.name } }] : []),
        ...(ticket.delivery === ReviewDelivery.Notify ? [{ kind: NoticeKind.FindingPublished, excerpt: null, target: about }] : []),
      ]
    }
    case "commented": {
      const { mentions = [], text } = occurrence.turn
      return mentions.some(person => person.id === id) ? [{ kind: NoticeKind.Mentioned, excerpt: text, target: about }] : []
    }
    case "ticket_resolved": {
      const { discussion, conclusion } = occurrence.resolution
      return discussion.some(({ speaker }) => speaker.id === id) ? [{ kind: NoticeKind.TicketResolved, excerpt: conclusion, target: about }] : []
    }
    case "conclusion_settled": {
      const { resolution, admission } = occurrence
      if (resolution.resolver.id !== id) return []
      if (admission.status !== AdmissionStatus.Admitted) return [{ kind: NoticeKind.ConclusionFailed, excerpt: failure, target: about }]
      return [{ kind: NoticeKind.ConclusionAdmitted, excerpt: resolution.conclusion, target: { type: "belief", belief: belief!.ref, label: belief!.subject } }]
    }
  }
}

// Who is told what. A person is told of one occurrence once, by the most specific kind that they left on, and never of
// what they did themselves or of what happened before they came. Throws if the record makes no notice that can be read.
export function noticesOf(occurrence: Occurrence, recipients: Recipient[], background: Background, choices: Choices): Notice[] {
  const actor = actorOf(occurrence)
  return recipients.flatMap(person => {
    const isOwn = actor?.kind === ActorKind.Human && actor.id === person.id
    if (isOwn || (person.since !== null && occurrence.at < person.since)) return []
    const hidden = hiddenFrom(person.isAdmin)
    const draft = draftsFor(occurrence, person, background, choices).find(({ kind }) => !hidden.includes(kind) && choices.isEnabled(person.id, kind))
    if (!draft) return []
    const { kind, excerpt, target } = draft
    return [Notice.parse({ personId: person.id, kind, actor, excerpt: excerpt && shortened(excerpt), target: { ...target, label: shortened(target.label) } })]
  })
}
