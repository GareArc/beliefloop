import { z } from "zod"
import { hasDuplicates, Id, Text } from "../../contracts"

// The preset workspace of `workspace.yaml`. It is deployment configuration and is never stored.
const WorkspaceFile = z
  .strictObject({
    workspace: z.strictObject({ id: Id, name: Text }),
    groups: z.array(z.strictObject({ id: Id, name: Text })),
    members: z.array(z.strictObject({ id: Id, name: Text, title: Text.optional(), groups: z.array(Id).default([]) })).min(1),
  })
  .refine(({ members }) => !hasDuplicates(members, ({ id }) => id), "must not repeat a member")
  .refine(({ members, groups }) => members.every(member => member.groups.every(id => groups.some(group => group.id === id))), "a member is in an unknown group")

export type Directory = {
  workspace: { id: Id; name: string }
  groups: { id: Id; name: string }[]
  members: { id: Id; name: string; title: string | null; groupIds: Id[] }[]
  // The member with this ID, or the first one for null. Null if there is no such member.
  memberOf(id: string | null): Directory["members"][number] | null
}

// `value` is the content of the file, already read as YAML.
export function toDirectory(value: unknown): Directory {
  const { workspace, groups, members } = WorkspaceFile.parse(value)
  const known = members.map(({ id, name, title, groups: groupIds }) => ({ id, name, title: title ?? null, groupIds }))
  return { workspace, groups, members: known, memberOf: id => (id === null ? known[0]! : (known.find(member => member.id === id) ?? null)) }
}
