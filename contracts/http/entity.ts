import { z } from "zod"
import { beliefKey, BeliefRef } from "../cognition/belief"
import { SourceLocator, SourceRef } from "../cognition/source"
import { Id, Text, type ValueOf } from "../primitives"
import { displayId, DisplayKind } from "./operation"

// One way to name anything that a member may open, for the views that show records of several kinds: the Belief explorer,
// the search over everything and the citations of the assistant. The texts of `describe` are part of the OpenAPI document.

// - source: one capture, which never changes.
// - document: a document of the team with all its versions. Each version has a capture of its own.
export const EntityKind = {
  Ticket: "ticket",
  Belief: "belief",
  Source: "source",
  Document: "document",
  Judgment: "judgment",
  Topic: "topic",
  Member: "member",
} as const
export type EntityKind = ValueOf<typeof EntityKind>

const TicketEntity = z.strictObject({ kind: z.literal(EntityKind.Ticket), ticketId: Id })
const BeliefEntity = z.strictObject({ kind: z.literal(EntityKind.Belief), belief: BeliefRef })
const SourceEntity = z.strictObject({ kind: z.literal(EntityKind.Source), source: SourceRef })

export const EntityRef = z
  .discriminatedUnion("kind", [
    TicketEntity,
    BeliefEntity,
    SourceEntity,
    z.strictObject({ kind: z.literal(EntityKind.Document), document: Text }),
    z.strictObject({ kind: z.literal(EntityKind.Judgment), operationId: Id }),
    z.strictObject({ kind: z.literal(EntityKind.Topic), topicId: Id }),
    z.strictObject({ kind: z.literal(EntityKind.Member), memberId: Id }),
  ])
  .describe("One record by its stable reference. A Belief is an exact revision")
export type EntityRef = z.infer<typeof EntityRef>
// What an answer can rest on.
export const EvidenceRef = z.discriminatedUnion("kind", [TicketEntity, BeliefEntity, SourceEntity])
export type EvidenceRef = z.infer<typeof EvidenceRef>

const KEY = new RegExp(`^(${Object.values(EntityKind).join("|")}):.+$`)
export const EntityKey = Text.regex(KEY, "must be <kind>:<id>").describe(
  "`<kind>:<id>`, derived from the reference, so the same record has the same key in every answer. A Belief has its revision in it, as `belief:<belief_id>@<revision>`. A capture has no locator in it",
)
export type EntityKey = z.infer<typeof EntityKey>

function idOf(ref: EntityRef): string {
  switch (ref.kind) {
    case EntityKind.Ticket:
      return ref.ticketId
    case EntityKind.Belief:
      return beliefKey(ref.belief)
    case EntityKind.Source:
      return ref.source.source_id
    case EntityKind.Document:
      return ref.document
    case EntityKind.Judgment:
      return ref.operationId
    case EntityKind.Topic:
      return ref.topicId
    case EntityKind.Member:
      return ref.memberId
  }
}
export const entityKey = (ref: EntityRef): EntityKey => `${ref.kind}:${idOf(ref)}`

const opens = <const O extends string, P extends z.ZodRawShape = {}, Q extends z.ZodRawShape = {}>(operation: O, params: P = {} as P, query: Q = {} as Q) =>
  z.strictObject({ operation: z.literal(operation), params: z.strictObject(params), query: z.strictObject(query) })
export const Destination = z
  .discriminatedUnion("operation", [
    opens("getTicket", { ticketId: Id }),
    opens("getBelief", { beliefKey: Text }),
    opens("getSource", { sourceId: Id }),
    opens("getSourceFragment", { sourceId: Id }, { locator: SourceLocator }),
    opens("getDocument", { document: Text }),
    opens("getJudgment", { operationId: Id }),
    opens("getTopic", { topicId: Id }),
    // The directory holds every member. No operation opens one alone.
    opens("listMembers"),
  ])
  .describe("The operation of this API that opens the record, with its parameters as they stand in the URL. It follows from the reference")
export type Destination = z.infer<typeof Destination>

export function destinationOf(ref: EntityRef): Destination {
  switch (ref.kind) {
    case EntityKind.Ticket:
      return { operation: "getTicket", params: { ticketId: ref.ticketId }, query: {} }
    case EntityKind.Belief:
      return { operation: "getBelief", params: { beliefKey: beliefKey(ref.belief) }, query: {} }
    case EntityKind.Source: {
      const { source_id: sourceId, locator } = ref.source
      return locator === undefined ? { operation: "getSource", params: { sourceId }, query: {} } : { operation: "getSourceFragment", params: { sourceId }, query: { locator } }
    }
    case EntityKind.Document:
      return { operation: "getDocument", params: { document: ref.document }, query: {} }
    case EntityKind.Judgment:
      return { operation: "getJudgment", params: { operationId: ref.operationId }, query: {} }
    case EntityKind.Topic:
      return { operation: "getTopic", params: { topicId: ref.topicId }, query: {} }
    case EntityKind.Member:
      return { operation: "listMembers", params: {}, query: {} }
  }
}

const DISPLAYED: Partial<Record<EntityKind, DisplayKind>> = {
  [EntityKind.Ticket]: DisplayKind.Finding,
  [EntityKind.Belief]: DisplayKind.Belief,
  [EntityKind.Source]: DisplayKind.Source,
  [EntityKind.Judgment]: DisplayKind.Judgment,
}

const linkOf = <R extends z.ZodType>(ref: R) =>
  z.strictObject({
    key: EntityKey,
    ref,
    displayId: Text.nullable().describe("A short label for people. Null for a document, a Topic and a member, whose title says enough"),
    title: Text.describe("The recorded words that name it: a question, a claim, a location or a name"),
    destination: Destination,
  })
export const EntityLink = linkOf(EntityRef)
export type EntityLink = z.infer<typeof EntityLink>
export const EvidenceLink = linkOf(EvidenceRef)
export type EvidenceLink = z.infer<typeof EvidenceLink>

export function toLink<R extends EntityRef>(ref: R, title: string) {
  const shown = DISPLAYED[ref.kind]
  const id = ref.kind === EntityKind.Belief ? ref.belief.belief_id : idOf(ref)
  return { key: entityKey(ref), ref, displayId: shown ? displayId(shown, id) : null, title, destination: destinationOf(ref) }
}

// An answer that counts or connects public records says what stays out of it. It is always the same, because a difference
// would tell that there is something.
export const NotShown = z
  .array(z.enum(["private_reviews"]))
  .length(1)
  .describe("What stays out of this answer. `private_reviews`: questions that wait for their review or were dropped by it, and the work on them. It is the same in every answer, so it does not say whether there are any")
export const NOT_SHOWN: z.infer<typeof NotShown> = ["private_reviews"]
