import { ExecutionMode } from "@beliefloop/contracts/http"
import { createEvidenceHandlers } from "../application/evidence"
import { createFindingViews } from "../application/findings"
import type { IdentityService } from "../application/identity"
import { createIntakeActivity } from "../application/intake"
import type { defineWorkspace } from "../application/organization"
import { createTopicHandlers, createTopicSearch } from "../application/topics"
import { createWorkspaceHandlers, type WorkspacePorts } from "../application/workspace"
import type { Cognition } from "./cognition"
import type { Identified } from "./identity"
import type { CompositionOptions } from "./options"
import type { Foundation } from "./platform"

export type KnowledgeParts = Pick<Foundation, "clock" | "directory" | "stores" | "traces" | "core"> &
  Pick<Cognition, "interaction" | "topics" | "sources"> &
  Pick<Identified, "people"> & {
    authentication: IdentityService["authentication"]
    welcome: WorkspacePorts["welcome"]
    workspace: ReturnType<typeof defineWorkspace>
    session: CompositionOptions["session"]
  }

// What every member reads and takes part in: findings, Beliefs, captures, judgments and Topics. Only the discussion and the
// personal read state write.
export function createKnowledge({ clock, directory, stores, traces, core, interaction, topics, sources, people, authentication, welcome, workspace, session }: KnowledgeParts) {
  return {
    ...createWorkspaceHandlers({
      workspace: async () => ({ id: directory.workspace.id, name: (await workspace.current()).values.name }),
      people,
      authentication,
      welcome,
      interaction,
      topics,
      canonical: core,
      clock,
      session: session ?? { mode: ExecutionMode.Live, note: null },
    }),
    ...createEvidenceHandlers({
      canonical: core,
      catalog: stores.catalog,
      log: stores.log,
      traces,
      interaction,
      findings: createFindingViews({ interaction, topics }),
      topics: createTopicSearch(topics),
      intake: createIntakeActivity(sources),
      captures: sources,
    }),
    ...createTopicHandlers(topics),
  }
}
