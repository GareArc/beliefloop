import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { type ModelUsage, OperationError, OperationErrorCode } from "../../../../contracts"
import { CliDriver } from "../../../modules/models"
import { type Driver, Finish } from "./driver"
import { broken, parsed } from "./session"

const misconfigured = (message: string) => new OperationError(OperationErrorCode.Misconfigured, message)

// REFUSED at present, see REFUSED_DRIVERS. Its terms forbid to use it as the model behind another agent loop. It also keeps a
// tool that nothing removes, asks again after each call of a tool, and cannot limit the output. The driver ends such a turn as
// soon as it sees it, which is too late to prevent the second request.

const AGENT = "beliefloop"
const agentOf = (instructions: string) => `---
name: ${AGENT}
description: Answers one request
tools: []
excludeDefaultComponents: true
mainAgent: true
subagent: false
---
${instructions}
`
const ARGUMENTS = ["--input-format", "stream-json", "--output-format", "stream-json", "--no-server", "--disable-slash-commands", "--agent", AGENT]

const Tokens = z.int().nonnegative()
const Usage = z.object({ input_tokens: Tokens, output_tokens: Tokens, thinking_tokens: Tokens, cache_read_tokens: Tokens })
const Init = z.object({ init: z.object({ agent: z.string(), model: z.string().optional() }) })
const Step = z.object({ step_update: z.object({ step_index: Tokens, state: z.string(), step_type: z.string(), text_delta: z.string().optional(), usage: Usage.optional() }) })
const Result = z.object({ result: z.object({ status: z.string() }) })
const Settings = z.object({ modelProvider: z.string().optional(), useG1Credits: z.boolean().optional() })

function usageOf({ input_tokens, output_tokens, thinking_tokens, cache_read_tokens }: z.infer<typeof Usage>): ModelUsage {
  const cachedInputTokens = cache_read_tokens <= input_tokens ? cache_read_tokens : null
  const reasoningTokens = thinking_tokens <= output_tokens ? thinking_tokens : null
  return { inputTokens: input_tokens, cachedInputTokens, outputTokens: output_tokens, reasoningTokens, totalTokens: input_tokens + output_tokens }
}

export const antigravity: Driver = {
  name: CliDriver.Antigravity,
  versions: ["1.6.4"],
  // It has no commands for its login: it asks for it when somebody starts it at a terminal.
  account: { login: [], status: ["models"], logout: [] },
  environment: home => ({ HOME: home }),

  async version(workspace) {
    const { code, output } = await workspace.command(["--version"])
    return code === 0 ? (/(\d+\.\d+\.\d+)/.exec(output)?.[1] ?? null) : null
  },

  // It does not say how it is signed in. Its settings can only show that a call would be billed.
  async loginProblem(_, home) {
    const file = Bun.file(join(home, ".gemini/antigravity-cli/settings.json"))
    if (!(await file.exists())) return null
    const settings = Settings.safeParse(parsed(await file.text()))
    if (!settings.success) return "The settings of Antigravity cannot be read"
    const { modelProvider, useG1Credits } = settings.data
    return modelProvider !== undefined || useG1Credits ? "Antigravity is set up to bill its calls" : null
  },

  async run({ model, instructions, prompt, maxOutputTokens, onText, dispatch }, workspace, ledger) {
    await mkdir(join(workspace.directory, ".agents/agents"), { recursive: true })
    await workspace.file(`.agents/agents/${AGENT}.md`, agentOf(instructions))
    const session = workspace.open([...ARGUMENTS, "--model", model])
    await dispatch(() => {
      session.send({ event: "user", message: { content: prompt } })
      session.endInput()
    })

    let text = ""
    let answering: number | null = null
    for await (const frame of session.frames) {
      if (frame.event === "init") {
        const init = Init.safeParse(frame).data?.init
        if (init?.agent !== AGENT) throw misconfigured("Antigravity did not start with the agent that has no tools")
        if (init.model !== undefined && init.model !== model) throw misconfigured("Antigravity started with another model")
        ledger.model = model
      } else if (frame.event === "step_update") {
        const step = Step.safeParse(frame).data?.step_update
        if (!step) throw broken("printed something that is not its protocol")
        if (step.step_type === "user_input") continue
        if (step.step_type !== "agent_response") throw broken("tried to do more than answer")
        if (ledger.model === null) throw broken("answered before it said what it can do")
        if (answering !== step.step_index) {
          answering = step.step_index
          ledger.requests += 1
          if (ledger.requests > 1) throw broken("asked its model a second time")
        }
        if (step.text_delta) {
          text += step.text_delta
          onText(step.text_delta)
        }
        if (step.usage) ledger.usage = usageOf(step.usage)
      } else if (frame.event === "result") {
        if (Result.safeParse(frame).data?.result.status !== "SUCCESS" || answering === null) break
        const isTooLong = ledger.usage !== null && ledger.usage.outputTokens > maxOutputTokens
        return { text, finish: isTooLong ? Finish.Truncated : Finish.Complete }
      }
    }
    if (answering === null) throw new OperationError(OperationErrorCode.Unavailable, "The provider of Antigravity did not answer the request")
    throw broken("broke off its answer")
  },
}
