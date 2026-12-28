import { type Handlers, type SecretState, type SETTINGS_OPERATIONS, SettingsArea, type SettingsSummary } from "@beliefloop/contracts/http"
import type { CurrentSettings, SecretReading, SettingsActor, SettingsService } from "../modules/settings"

export const memberOfActor = (actor: SettingsActor | null) => (actor?.kind === "member" ? actor.memberId : null)
const NEVER_SET: SecretState = { isSet: false, isReadable: true }
const stateOf = (reading: SecretReading | undefined): SecretState => (reading ? { isSet: reading.isReadable, isReadable: reading.isReadable } : NEVER_SET)

// What the settings of every area show about their version.
export const metaOf = ({ version, origin, updatedAt, updatedBy }: Pick<CurrentSettings<unknown>, "version" | "origin" | "updatedAt" | "updatedBy">) => ({
  version,
  origin,
  updatedAt,
  updatedBy: memberOfActor(updatedBy),
})
export const secretOf = ({ stored }: Pick<CurrentSettings<unknown>, "stored">, name: string): SecretState => stateOf(stored[name])

export function createSettingsHandlers({ overview, records }: Pick<SettingsService, "overview" | "records">): Handlers<typeof SETTINGS_OPERATIONS> {
  return {
    async listSettings() {
      const known = new Map((await overview()).map(found => [found.area, found]))
      const areas = Object.values(SettingsArea).toSorted().map((area): SettingsSummary => {
        const found = known.get(area)
        if (!found) return { area, version: 0, origin: "default", updatedAt: null, updatedBy: null, secrets: {} }
        return { area, ...metaOf(found), secrets: Object.fromEntries(Object.entries(found.stored).map(([name, reading]) => [name, stateOf(reading)])) }
      })
      return { areas }
    },

    async listSettingsChanges({ query }) {
      const { items, total } = await records(query)
      const { limit, offset } = query
      return {
        items: items.map(({ actor, area, correlationId: _, ...record }) => ({ ...record, area: area as SettingsArea, actor: { kind: actor.kind, memberId: memberOfActor(actor) } })),
        total,
        limit,
        offset,
      }
    },
  }
}
