import { Permission } from "@beliefloop/contracts/http"
import { useNavigate } from "@tanstack/react-router"
import { Building2, Cpu, GitBranch, KeyRound, Sliders } from "lucide-react"
import type { ComponentType } from "react"
import { useApiQuery, useViewer } from "@/api/hooks"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { GitHubSettingsSection } from "@/features/settings/github-settings-section"
import { ModelsSettingsSection } from "@/features/settings/models-settings-section"
import { RuntimeSettingsSection } from "@/features/settings/runtime-settings-section"
import { computeSectionAttention, SETTINGS_SECTIONS, type SettingsSection } from "@/features/settings/settings-helpers"
import { AdminAccessRequired } from "@/features/settings/settings-shared"
import { SignInSettingsSection } from "@/features/settings/sign-in-settings-section"
import { WorkspaceSettingsSection } from "@/features/settings/workspace-settings-section"
import { useShell } from "@/features/shell/workbench-layout"

const SECTION_META: Record<SettingsSection, { label: string; icon: ComponentType<{ className?: string }> }> = {
  models: { label: "Models", icon: Cpu },
  github: { label: "GitHub", icon: GitBranch },
  "sign-in": { label: "Sign-in", icon: KeyRound },
  runtime: { label: "Runtime", icon: Sliders },
  workspace: { label: "Workspace", icon: Building2 },
}

export function SettingsWorkspace({ activeSection }: { activeSection: SettingsSection }) {
  const navigate = useNavigate()
  const { menuButton, statusIndicator } = useShell()
  const { session } = useViewer()
  const statusQuery = useApiQuery("getStatus", undefined, { enabled: Boolean(session) })

  const canManageWorkspace = session?.permissions.includes(Permission.ManageWorkspace) ?? false
  if (!canManageWorkspace) {
    return <AdminAccessRequired menuButton={menuButton} statusIndicator={statusIndicator} />
  }

  const attention = computeSectionAttention(statusQuery.data)

  const setSection = (section: string) => {
    void navigate({ to: "/settings/$section", params: { section } })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Header bar — aligned with Members / Data sources / Activity */}
      <header className="flex h-[var(--bar)] flex-none items-center gap-2.5 border-b border-hairline-subtle px-5">
        {menuButton}
        <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Settings</h1>
        <div className="ml-auto flex items-center">{statusIndicator}</div>
      </header>

      {/* Subbar tabs — aligned with Data sources & Activity */}
      <Tabs value={activeSection} onValueChange={setSection} className="flex flex-none items-center border-b border-hairline-subtle px-5">
        <TabsList aria-label="Settings sections">
          {SETTINGS_SECTIONS.map(section => {
            const meta = SECTION_META[section]
            const Icon = meta.icon
            const needsAttention = attention[section]
            return (
              <TabsTrigger key={section} value={section}>
                <Icon className="size-4" />
                <span>{meta.label}</span>
                {needsAttention && <span aria-label="Attention needed" className="size-1.5 rounded-full bg-warning" />}
              </TabsTrigger>
            )
          })}
        </TabsList>
      </Tabs>

      {/* Main scroll body — unified single-column max-w-3xl container */}
      <div className="bl-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-6 py-6 pb-16">
          {activeSection === "models" && <ModelsSettingsSection />}
          {activeSection === "github" && <GitHubSettingsSection />}
          {activeSection === "sign-in" && <SignInSettingsSection />}
          {activeSection === "runtime" && <RuntimeSettingsSection />}
          {activeSection === "workspace" && <WorkspaceSettingsSection />}
        </div>
      </div>
    </div>
  )
}
