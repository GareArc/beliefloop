import { ActorKind } from "@beliefloop/contracts"
import { audited, createAuditHandlers, groupRules, intakeRules, signInRules } from "../application/audit"
import { createGitHubDiagnosticsHandlers } from "../application/github-diagnostics"
import { createGitHubSettingsHandlers, gitHubTokenState } from "../application/github-settings"
import { createIntakeService } from "../application/intake"
import { createMemberHandlers } from "../application/members"
import { createOrganizationHandlers, defineWorkspace } from "../application/organization"
import { createSettingsHandlers } from "../application/settings"
import { createSignInSettingsHandlers } from "../application/sign-in-settings"
import { modelOf } from "../application/status"
import type { Cognition } from "./cognition"
import type { Identified } from "./identity"
import type { Foundation } from "./platform"

export type AdministrationParts = Pick<Foundation, "clock" | "log" | "directory" | "settingsService" | "gitHubCredential" | "modelSettings" | "audit" | "auditReader"> &
  Pick<Cognition, "sources" | "interaction"> &
  Pick<Identified, "people" | "members" | "groups" | "signIn"> & { workspace: ReturnType<typeof defineWorkspace> }

// What Admins manage: the record of the settings, the sign-in, members and groups, and what is collected with which token.
// The models stand in `measurement.ts`.
export function createAdministration({ clock, log, directory, settingsService, gitHubCredential, modelSettings, audit, auditReader, sources, interaction, people, members, groups, signIn, workspace }: AdministrationParts) {
  const now = () => clock.now()
  const intake = createIntakeService({
    sources,
    tickets: interaction,
    tokenState: () => gitHubTokenState(gitHubCredential),
    hasModelKey: async () => {
      const { isMissing, isHalted } = modelOf(await modelSettings.readiness(), [ActorKind.Provider])
      return !isMissing && !isHalted
    },
    now,
  })
  return {
    // The versions of all settings and who changed them (#93). What a setting means stands with its owner.
    ...createSettingsHandlers(settingsService),
    // Everything that was done to the administration, and who signed in (#123).
    ...createAuditHandlers(auditReader),
    // The client at Google and the domain (#94).
    ...audited(audit, createSignInSettingsHandlers(signIn), signInRules(signIn?.changes ?? null)),
    // Members, workspace and groups (#86, #95).
    ...createMemberHandlers({ people, members }),
    ...audited(audit, createOrganizationHandlers({ workspaceId: directory.workspace.id, workspace, people, groups }), groupRules(groups)),
    // Repositories and documents (#87), and the credential of GitHub (#97).
    ...audited(audit, intake, intakeRules(sources)),
    ...createGitHubSettingsHandlers({ credential: gitHubCredential, canStoreToken: modelSettings.canStoreKeys, sources, now, log }),
    // What GitHub says now, and how the last readings of each repository went (#122).
    ...createGitHubDiagnosticsHandlers({ sources, tokenState: () => gitHubTokenState(gitHubCredential), now }),
  }
}
