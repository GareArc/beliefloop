import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { CognitiveWorkUnit, Id, OperationError, SearchQuery, type ValueOf } from "../contracts"
import { ExecutionMode } from "../contracts/http"
import { operatorSources } from "./application/audit"
import { type Application, compose, type CompositionOptions, type IdentityOption } from "./composition"
import { createHttpApp } from "./infrastructure/http/app"
import { framesOf, toOperationError } from "./runtime/failure"
import { pause } from "./shared/clock"
import { ACCOUNT_ACTIONS, type AccountAction, runAccountCommand } from "./infrastructure/models"
import { parseInstallations } from "./modules/models"
import { BackgroundWork, loadAuthSettings, loadConfig, type ServerConfig } from "./shared/config"
import { type Log, logToConsole } from "./shared/log"
import { parseSourcesCommand, SOURCES_USAGE } from "./sources-command"

const ExitCode = { Done: 0, Failed: 1 } as const
type ExitCode = ValueOf<typeof ExitCode>

// `stop` aborts on SIGTERM and SIGINT.
type Run = (call: { app: Application; config: ServerConfig; log: Log; stop: AbortSignal }) => Promise<ExitCode>
type Command = (argv: string[]) => Run

// Something that stops the start, with a message that an operator needs.
class StartupError extends Error {
  override name = "StartupError"

  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message)
  }
}

function listen({ host, port }: ServerConfig, fetch: (request: Request) => Response | Promise<Response>) {
  try {
    return Bun.serve({ hostname: host, port, fetch })
  } catch (error) {
    const { code } = error as { code?: string }
    throw new StartupError(`Cannot listen on ${host}:${port}`, code)
  }
}

const aborted = (signal: AbortSignal) =>
  new Promise<void>(resolve => {
    if (signal.aborted) resolve()
    else signal.addEventListener("abort", () => resolve(), { once: true })
  })

const SIGN_IN_CHECK_MS = 2_000

// Nobody could see or stop what a server without a sign-in does. So it does nothing on its own until people can sign in:
// it asks neither GitHub nor a model. What waits stays stored and is taken up then, without a restart if the first setup
// or a recovery ends the wait. The server stays up meanwhile, so that its health probe can say why.
async function startWork(app: Application, { backgroundWork }: ServerConfig, log: Log, stop: AbortSignal): Promise<void> {
  // What the log says already.
  let told: string | null = null
  // Returns whether there is nothing left to wait for.
  async function tryToStart(): Promise<boolean> {
    // A database that does not answer now can do so later.
    const state = await app.identity.state().catch(() => null)
    if (stop.aborted) return true
    if (!state) return false
    const { isSetupRequired, problems } = state
    if (isSetupRequired || problems.length > 0) {
      const found = JSON.stringify(state)
      if (told !== found && isSetupRequired) log("setup_required", { action: "Run `setup-code` at the command line of this server, and open the address that it prints. Until then nobody can sign in, and nothing is collected, read or investigated" })
      else if (told !== found) log("sign_in_not_configured", { problems, action: "Correct this. A setting of the environment needs a restart. Until then every business operation is refused, and nothing is collected, read or investigated" })
      told = found
      return false
    }
    if (told !== null) log("sign_in_configured")
    app.projections.start()
    app.assistance.start()
    app.collection.start()
    app.resolutions.start()
    app.deliveries.start()
    // What they would take up stays stored, and a later start with them takes it up.
    if (backgroundWork !== BackgroundWork.Off) {
      app.investigations.runtime.start()
      app.investigations.maintenance.start()
    }
    return true
  }
  async function wait(): Promise<void> {
    do await pause(app.clock, SIGN_IN_CHECK_MS, stop)
    while (!stop.aborted && !(await tryToStart()))
  }
  if (!(await tryToStart())) void wait()
}

const DEFAULT_COMMAND = "serve"
const WEB_DIR = fileURLToPath(new URL("../dist/web", import.meta.url))
const COMMANDS: Readonly<Record<string, Command>> = {
  // The application itself.
  [DEFAULT_COMMAND]: () => async ({ app, config, log, stop }) => {
    const http = createHttpApp(() => app.readiness(), { webDir: WEB_DIR, api: app.api })
    const server = listen(config, http.fetch)
    await startWork(app, config, log, stop)
    if (config.backgroundWork !== BackgroundWork.Full) log("background_work_limited", { mode: config.backgroundWork, note: BACKGROUND_NOTES[config.backgroundWork] })
    // Last, because whoever waits for this line may stop the process right after it.
    log("listening", { host: config.host, port: server.port })
    await aborted(stop)
    await Promise.all([app.investigations.runtime.stop(), app.investigations.maintenance.stop(), app.collection.stop(), app.resolutions.stop(), app.deliveries.stop(), app.assistance.stop()])
    // This cuts the connections at once. Its promise settles only when every request handler has ended, which can take
    // forever, so nothing waits for it.
    server.stop(true).catch(() => {})
    return ExitCode.Done
  },

  // A code for the first setup, or with --recover for replacing a sign-in that lets nobody in any more. It goes to whoever
  // runs this and not to the log. The server can run meanwhile.
  "setup-code": argv => {
    const { values } = parseArgs({ args: argv, options: { recover: { type: "boolean", default: false } } })
    return async ({ app }) => {
      const { code, expiresAt, address } = await app.identity.issueSetupCode({ isRecovery: values.recover }).catch(error => {
        throw error instanceof OperationError ? new StartupError(error.message, error.code) : error
      })
      console.log(`\nSetup code: ${code}\nEnter it at ${address}\nIt works once, until ${expiresAt}. Every earlier code has ended.\n`)
      return ExitCode.Done
    }
  },

  // Brings the projection up to the Commit Log as it is now, recomputes clusters and exits. Opens no port.
  sync: () => async ({ app, log, stop }) => {
    try {
      await app.memoryStorage.prepare()
      const report = await app.memory.sync.catchUp({ signal: stop })
      const clusters = await app.memory.clusters.refresh()
      log("projection_synced", { ...report, clusters })
      return ExitCode.Done
    } catch (error) {
      if (!(error instanceof OperationError)) throw error
      log("projection_sync_failed", { code: error.code, message: error.message })
      return ExitCode.Failed
    }
  },

  // Rebuilds the Memory projection from Core alone: a fresh generation from a canonical snapshot plus the Commit Log
  // after it, then clusters. Writes only to the Memory database. The old generation serves until the new one is active.
  "rebuild-memory": () => async ({ app, log, stop }) => {
    try {
      await app.memoryStorage.prepare()
      const report = await app.memory.sync.rebuild({ signal: stop })
      const clusters = await app.memory.clusters.refresh()
      log("memory_rebuilt", { ...report, clusters })
      return ExitCode.Done
    } catch (error) {
      if (!(error instanceof OperationError)) throw error
      log("memory_rebuild_failed", { code: error.code, message: error.message })
      return ExitCode.Failed
    }
  },

  // One search through the Cognitive Interface, as it is now: search --text <query> [--scope <text>] [--limit <n>]
  // [--include-retired]. Prints the result. It neither syncs nor waits.
  search(argv) {
    const query = parseSearch(argv)
    return async ({ app, log, stop }) => {
      const result = await app.memory.read.search(query, { outsideRun: true, signal: stop })
      log("searched", { query, ...result })
      return ExitCode.Done
    }
  },

  // Configures and runs the built-in sources: see `SOURCES_USAGE`.
  sources(argv) {
    const run = parseSourcesCommand(argv)
    if (!run) throw new StartupError(SOURCES_USAGE)
    return async ({ app, log, stop }) => {
      const stopped = aborted(stop).then(() => app.collection.stop())
      try {
        const succeeded = await run(operatorSources(app.audit, app.sources), log)
        if (stop.aborted) await stopped
        return succeeded ? ExitCode.Done : ExitCode.Failed
      } catch (error) {
        if (!(error instanceof OperationError)) throw error
        log("sources_failed", { code: error.code, message: error.message })
        return ExitCode.Failed
      }
    }
  },

  // Dispatches what waits and works until no task is pending. Opens no port and starts no timer. Seeds that wait for the
  // next period and candidates in their quiet window stay stored, are counted in the last line and are no failure.
  drain: () => async ({ app, log, stop }) => {
    const { runtime } = app.investigations
    const stopped = aborted(stop).then(() => runtime.stop())
    const result = await runtime.drain()
    if (stop.aborted) await stopped
    log("drained", result)
    return result.failed + result.pending > 0 ? ExitCode.Failed : ExitCode.Done
  },

  // One bounded pass of Dream now: guidance that waits, and then a random sample. Prints what each check decided.
  maintain: () => async ({ app, log, stop }) => {
    const { maintenance } = app.investigations
    const stopped = aborted(stop).then(() => maintenance.stop())
    const checks = await maintenance.pass()
    if (stop.aborted) await stopped
    for (const check of checks) log("maintained", check)
    log("maintenance_ended", { checks: checks.length, guidanceWaiting: (await app.sources.pendingMaintenance()).length })
    return ExitCode.Done
  },

  // One attempt at explicit seeds: investigate --task <id> --seed <belief> [--seed …]
  investigate(argv) {
    const { taskId, seeds } = parseInvestigation(argv)
    return async ({ app, log, stop }) => {
      try {
        await app.investigations.investigate(taskId, seeds, stop)
        log("investigated", { taskId })
        return ExitCode.Done
      } catch (error) {
        if (!(error instanceof OperationError)) throw error
        log("investigation_failed", { taskId, code: error.code, message: error.message })
        return ExitCode.Failed
      }
    }
  },
}

const ACCOUNT_COMMAND = "model-account"
// Signs a command-line tool of models.yaml in or out, or says how it is signed in: model-account <login|status|logout>
// <installation> [further options of the tool]. It needs neither a database nor a running server.
async function runAccount([action, name, ...further]: string[], modelConfig?: string): Promise<ExitCode> {
  const installations = parseInstallations(modelConfig ?? (await Bun.file(new URL("../models.yaml", import.meta.url)).text()))
  const isKnown = name !== undefined && Object.hasOwn(installations, name)
  if (!ACCOUNT_ACTIONS.includes(action as AccountAction) || !isKnown) {
    throw new StartupError(`Usage: ${ACCOUNT_COMMAND} <${ACCOUNT_ACTIONS.join("|")}> <installation>. Installations in models.yaml: ${Object.keys(installations).join(", ") || "none"}`)
  }
  return (await runAccountCommand(installations[name]!, action as AccountAction, further)) === 0 ? ExitCode.Done : ExitCode.Failed
}

function parseInvestigation(argv: string[]) {
  const options = { task: { type: "string" }, seed: { type: "string", multiple: true } } as const
  const { values } = parseArgs({ args: argv, options })
  const task = Id.safeParse(values.task)
  const unit = CognitiveWorkUnit.safeParse({ seeds: (values.seed ?? []).map(belief_id => ({ belief_id })), minWatermark: 0 })
  if (!task.success || !unit.success) {
    throw new StartupError("Usage: investigate --task <id> --seed <belief> [--seed …], each seed once")
  }
  return { taskId: task.data, seeds: unit.data.seeds }
}

function parseSearch(argv: string[]): SearchQuery {
  const options = {
    text: { type: "string" },
    scope: { type: "string" },
    limit: { type: "string" },
    "include-retired": { type: "boolean" },
  } as const
  const { values } = parseArgs({ args: argv, options })
  const limit = values.limit === undefined ? undefined : Number(values.limit)
  const query = SearchQuery.safeParse({ text: values.text, scope: values.scope, limit, include_retired: values["include-retired"] })
  if (!query.success) throw new StartupError("Usage: search --text <query> [--scope <text>] [--limit <1-50>] [--include-retired]")
  return query.data
}

export type CliOptions = Partial<CompositionOptions>

// What the workspace says, so that nobody waits for a finding that no role looks for.
const BACKGROUND_NOTES: Readonly<Record<BackgroundWork, string | null>> = {
  [BackgroundWork.Full]: null,
  [BackgroundWork.Reduced]: "Development setting: background work is reduced. Only one role looks for findings, at most 20 Beliefs per hour.",
  [BackgroundWork.Off]: "Development setting: background work is off. New documents and conclusions are read, but nothing looks for findings.",
}

function withBackgroundWork(options: CliOptions & { log: Log }, work: BackgroundWork): CompositionOptions {
  if (work === BackgroundWork.Full) return options
  const { session = { mode: ExecutionMode.Live, note: null } } = options
  const note = [BACKGROUND_NOTES[work], session.note].filter(Boolean).join(" ")
  return { ...options, isReduced: work === BackgroundWork.Reduced, session: { ...session, note } }
}

// Only from the environment. A script that wants a simulated identity passes it itself.
const identityOf = (environment: Record<string, string | undefined>): IdentityOption => ({ kind: "google", auth: loadAuthSettings(environment) })

async function execute(argv: string[], options: CliOptions & { log: Log }): Promise<ExitCode> {
  const { log } = options
  const [name = DEFAULT_COMMAND, ...rest] = argv
  if (name === ACCOUNT_COMMAND) return runAccount(rest, options.modelConfig)
  if (!Object.hasOwn(COMMANDS, name)) throw new StartupError(`Commands: ${[...Object.keys(COMMANDS), ACCOUNT_COMMAND].join(", ")}`)
  const run = COMMANDS[name]!(rest)
  const config = loadConfig(process.env)
  // Only `serve` starts work in the background.
  const backgroundWork = name === DEFAULT_COMMAND ? config.backgroundWork : undefined
  const app = await compose(config, withBackgroundWork({ identity: identityOf(process.env), backgroundWork, ...options }, config.backgroundWork))
  const stop = new AbortController()
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      if (!stop.signal.aborted) log("stopping", { signal })
      stop.abort()
    })
  }
  try {
    return await run({ app, config, log, stop: stop.signal })
  } catch (error) {
    if (error instanceof StartupError) throw error
    log("command_failed", { code: toOperationError(error).code, at: framesOf(error) })
    return ExitCode.Failed
  } finally {
    await app.close()
    log("stopped")
  }
}

// Runs one command and ends the process. It exits explicitly, because Bun SQL keeps the process alive after a connection
// attempt times out, and an abandoned operation may still run.
export async function runCli(argv: string[], options: CliOptions = {}): Promise<never> {
  const log = options.log ?? logToConsole
  try {
    process.exit(await execute(argv, { ...options, log }))
  } catch (error) {
    const { name, code, message } = error as Error & { code?: string }
    log("startup_failed", { error: name, code, message })
    process.exit(ExitCode.Failed)
  }
}
