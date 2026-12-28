import type { SimulatedPerson } from "../../backend/tests/simulated-google"

// Invented settings and people of the acceptance run.
export const ACCEPTANCE = {
  clientId: "acceptance-client",
  clientSecret: "acceptance-client-secret",
  domain: "example.com",
  sessionSecret: "acceptance-session-secret-of-32-characters",
  admin: "ana@example.com",
  // Another secret than that of the sessions.
  settingsKey: "acceptance-settings-key-of-32-characters",
  // The simulated services accept these and no other ones.
  modelKeys: ["simulated-key", "simulated-second-key", "simulated-router-key"],
  // The provider lists both. The first one stands in models.yaml.
  models: ["deepseek-flash", "deepseek-other"],
  // At another vendor, which takes the last key only.
  routedModel: "example/small-1.5",
  githubToken: "simulated-github-token",
} as const

const workspace = (name: string, first: string): SimulatedPerson => ({ sub: `google-${first}`, name, email: `${first}@example.com`, hd: "example.com", email_verified: true })
export const PEOPLE = {
  ana: workspace("Ana Lopes", "ana"),
  ben: workspace("Ben Roth", "ben"),
  // The same name as a preset member of workspace.yaml.
  alex: workspace("Alex Chen", "alex"),
  // Two people of another Workspace, a private account, and an address that nobody verified.
  stranger: { sub: "google-stranger", name: "Sam Other", email: "sam@example.org", hd: "example.org", email_verified: true },
  guest: { sub: "google-guest", name: "Gil Guest", email: "gil@example.org", hd: "example.org", email_verified: true },
  private: { sub: "google-private", name: "Pat Private", email: "pat@example.com", email_verified: true },
  unverified: { ...workspace("Uma New", "uma"), email_verified: false },
} satisfies Record<string, SimulatedPerson>
export type PersonName = keyof typeof PEOPLE
