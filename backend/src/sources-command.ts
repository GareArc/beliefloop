import { basename } from "node:path"
import { parseArgs } from "node:util"
import { type DeliveryKey, type DocumentInput, parsePullRequestUrl, type Repository, type Sources, type VersionKey } from "./modules/sources"
import type { Log } from "./shared/log"

export const SOURCES_USAGE = `Usage: sources <command>
  list                                      repositories, documents and what is supported
  add | enable | disable | check <owner/name>
  archive | restore <owner/name>            hides it and ends the collection, or shows it again, still disabled
  sync <owner/name>                         collects now and works until nothing is due
  backfill <owner/name> [--since <date>] [--until <date>]    the same, back to a date or to the first pull request
  import <url>                              one merged pull request, without following its repository
  history <owner/name>                      every pull request that was found
  preview <file> [--name <name>]            what a version would capture
  upload <file> [--name <name>] [--guidance]   a new document
  update <file> [--name <name>]             a new version of a document
  guidance <name> on|off
  show | retry <owner/name>#<number> | <document>@<version>
  drain                                     collects and works until nothing is due
  maintenance                               guidance versions that wait for Dream`

// Whether the command succeeded.
type Run = (sources: Sources, log: Log) => Promise<boolean>
type Options = { name?: string; since?: string; until?: string; guidance?: boolean }

// `<owner/name>#<number>` or `<document>@<version>`.
function toKey(text: string): DeliveryKey | null {
  const [, name, separator, digits] = /^(.+)([#@])([1-9]\d*)$/.exec(text) ?? []
  if (!name) return null
  return separator === "#" ? { repository: name, number: Number(digits) } : { document: name, version: Number(digits) }
}

async function readDocument(file: string, { name }: Options): Promise<DocumentInput> {
  return { name: name ?? basename(file), content: await Bun.file(file).bytes() }
}

async function drain(sources: Sources, log: Log): Promise<boolean> {
  const drained = await sources.drain()
  log("sources_drained", drained)
  return drained.failed + drained.pending === 0
}

// A collection that ended early is a failure, also if the repository still rests after an earlier one.
async function collectAndDrain(sources: Sources, log: Log, requested: Repository): Promise<boolean> {
  const succeeded = await drain(sources, log)
  const { repository, failure, pausedUntil } = (await sources.repositories()).find(({ repository }) => repository === requested.repository)!
  if (!failure && !pausedUntil) return succeeded
  log("collection_incomplete", { repository, failure, pausedUntil })
  return false
}

async function saveAndDrain(sources: Sources, log: Log, saved: VersionKey): Promise<boolean> {
  log("document_saved", saved)
  return drain(sources, log)
}

// Each command takes one argument or none, and only the options that it names.
type Command = { argument?: true; second?: true; options?: (keyof Options)[]; run(argument: string, options: Options, second: string): Run | null }

const forRepository = (change: (sources: Sources, repository: string) => Promise<object>): Command => ({
  argument: true,
  run: repository => async (sources, log) => {
    log("repository", { ...(await change(sources, repository)) })
    return true
  },
})

const COMMANDS: Readonly<Record<string, Command>> = {
  list: {
    run: () => async (sources, log) => {
      log("sources", { supported: sources.supported(), repositories: await sources.repositories(), documents: await sources.documents() })
      return true
    },
  },
  add: forRepository((sources, repository) => sources.addRepository(repository)),
  enable: forRepository((sources, repository) => sources.setEnabled(repository, true)),
  disable: forRepository((sources, repository) => sources.setEnabled(repository, false)),
  archive: forRepository((sources, repository) => sources.setArchived(repository, true)),
  restore: forRepository((sources, repository) => sources.setArchived(repository, false)),
  check: forRepository((sources, repository) => sources.checkAccess(repository)),
  history: forRepository(async (sources, repository) => ({ repository, pullRequests: await sources.pullRequests(repository) })),
  sync: {
    argument: true,
    run: repository => async (sources, log) => collectAndDrain(sources, log, await sources.sync(repository)),
  },
  backfill: {
    argument: true,
    options: ["since", "until"],
    run(repository, options) {
      const [since, until] = [options.since, options.until].map(date => (date === undefined ? undefined : new Date(date)))
      if ([since, until].some(date => date && Number.isNaN(date.getTime()))) return null
      return async (sources, log) => collectAndDrain(sources, log, await sources.backfill(repository, { since, until }))
    },
  },
  import: {
    argument: true,
    run: url => async (sources, log) => {
      const { pullRequest, isNew } = await sources.importPullRequest(parsePullRequestUrl(url))
      log("pull_request", { ...pullRequest, isNew })
      return drain(sources, log)
    },
  },
  preview: {
    argument: true,
    options: ["name"],
    run: (file, options) => async (sources, log) => {
      log("document_preview", { ...(await sources.preview(await readDocument(file, options))) })
      return true
    },
  },
  upload: {
    argument: true,
    options: ["name", "guidance"],
    run: (file, options) => async (sources, log) => {
      const document = await readDocument(file, options)
      return saveAndDrain(sources, log, await sources.addDocument({ ...document, guidance: options.guidance }))
    },
  },
  update: {
    argument: true,
    options: ["name"],
    run: (file, options) => async (sources, log) =>
      saveAndDrain(sources, log, await sources.addVersion(await readDocument(file, options))),
  },
  guidance: {
    argument: true,
    second: true,
    run(document, _, choice) {
      if (choice !== "on" && choice !== "off") return null
      return async (sources, log) => {
        log("document", { ...(await sources.setGuidance(document, choice === "on")) })
        return true
      }
    },
  },
  show: {
    argument: true,
    run(text) {
      const key = toKey(text)
      if (!key) return null
      return async (sources, log) => {
        const cognition = await sources.cognitionOf(key)
        log("cognition", { of: text, admitted: cognition !== null, ...cognition })
        return true
      }
    },
  },
  retry: {
    argument: true,
    run(text) {
      const key = toKey(text)
      if (!key) return null
      return async (sources, log) => {
        const retried = await sources.retry(key)
        log("retry", { of: text, retried })
        return retried && drain(sources, log)
      }
    },
  },
  drain: { run: () => drain },
  maintenance: {
    run: () => async (sources, log) => {
      log("maintenance", { pending: await sources.pendingMaintenance() })
      return true
    },
  },
}

// Null if the command cannot be understood.
export function parseSourcesCommand([name = "", ...argv]: string[]): Run | null {
  if (!Object.hasOwn(COMMANDS, name)) return null
  const command = COMMANDS[name]!
  const known = { name: { type: "string" }, since: { type: "string" }, until: { type: "string" }, guidance: { type: "boolean" } } as const
  const { values, positionals } = parseArgs({ args: argv, options: known, allowPositionals: true })
  const expected = command.second ? 2 : command.argument ? 1 : 0
  if (positionals.length !== expected) return null
  if (Object.keys(values).some(option => !command.options?.includes(option as keyof Options))) return null
  return command.run(positionals[0] ?? "", values, positionals[1] ?? "")
}
