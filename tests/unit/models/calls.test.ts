import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { ActorKind, type ExecutionContext, OperationError, OperationErrorCode, TraceEventName } from "../../../contracts"
import { accepted, completion, CHARGED, execution, fakeVendor, models, request, slow, status, USAGE } from "./support"

const vendor = fakeVendor()
const gatewayWith = (concurrentCalls: number) => models(vendor.url, { concurrentCalls }).generation(ActorKind.Dream)
const broken = new OperationError(OperationErrorCode.Unavailable, "The trace store is down")

function failingOn(event: string, context: ExecutionContext): ExecutionContext {
  const { record, recordJudgment } = context.trace
  const trace = {
    recordJudgment,
    record: (async entry => {
      if (entry.name === event) throw broken
      return record(entry)
    }) as typeof record,
  }
  return { ...context, trace }
}

describe("call slots", () => {
  test("never has more calls in flight than allowed", async () => {
    const gateway = gatewayWith(2)
    vendor.reply(...Array.from({ length: 6 }, () => slow(20, accepted())))
    const { context } = execution()
    await Promise.all(Array.from({ length: 6 }, () => gateway.generate(request, context)))
    expect(vendor.peak()).toBe(2)
  })

  test("a cancelled waiter takes no call, records nothing and leaves the queue working", async () => {
    const gateway = gatewayWith(1)
    const reason = new OperationError(OperationErrorCode.Timeout, "Stopped")
    const controller = new AbortController()
    const waiting = execution({ signal: controller.signal })
    vendor.reply(slow(80, accepted()), accepted())
    const before = vendor.received.length
    const first = gateway.generate(request, execution().context)
    const second = gateway.generate(request, waiting.context)
    const third = gateway.generate(request, execution().context)
    setTimeout(() => controller.abort(reason), 20)
    await expect(second).rejects.toBe(reason)
    expect(waiting.trace.events).toEqual([])
    expect(waiting.context.allowance.remaining().modelCalls).toBe(7)
    expect(await Promise.all([first, third])).toHaveLength(2)
    expect(vendor.received).toHaveLength(before + 2)
  })

  const throwing = z.string().transform(() => {
    throw new Error("broken schema")
  })
  test.each<[string, (context: ExecutionContext) => ExecutionContext, object]>([
    ["a recorder that fails at the start", context => failingOn(TraceEventName.CallStarted, context), {}],
    ["a recorder that fails at the end", context => failingOn(TraceEventName.CallEnded, context), {}],
    ["a schema that throws", context => context, { output: z.object({ answer: throwing }) }],
  ])("is free again after %s", async (_, change, requestChange) => {
    const gateway = gatewayWith(1)
    vendor.reply(accepted(), accepted())
    const failing = gateway.generate({ ...request, ...requestChange }, change(execution().context))
    await expect(failing).rejects.toBeInstanceOf(OperationError)
    vendor.reply(accepted())
    expect(await gateway.generate(request, execution().context)).toMatchObject({ type: "output" })
  })
})

describe("trace failures are not transport failures", () => {
  test("the vendor is not called when the start cannot be recorded", async () => {
    const { context } = execution()
    const before = vendor.received.length
    vendor.reply(accepted())
    await expect(gatewayWith(1).generate(request, failingOn(TraceEventName.CallStarted, context))).rejects.toBe(broken)
    expect(vendor.received).toHaveLength(before)
  })

  test.each([
    ["an answer", accepted(), 15_000 - 15],
    ["a transient failure", status(503), 15_000],
  ])("%s whose end cannot be recorded is charged once and not repeated", async (_, reply, tokens) => {
    const { context } = execution()
    const before = vendor.received.length
    vendor.reply(reply, accepted())
    await expect(gatewayWith(1).generate(request, failingOn(TraceEventName.CallEnded, context))).rejects.toBe(broken)
    expect(vendor.received).toHaveLength(before + 1)
    expect(context.allowance.remaining()).toEqual({ tokens, modelCalls: 6 })
  })
})

test("a schema that throws keeps the usage of the call", async () => {
  const { context, ended } = execution()
  const output = z.string().refine(() => {
    throw new Error("broken schema")
  })
  vendor.reply(completion({ content: '"x"' }, "stop", USAGE))
  await expect(gatewayWith(1).generate({ ...request, output }, context)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  expect(ended()).toEqual([expect.objectContaining({ model: expect.objectContaining({ usage: CHARGED }) })])
})
