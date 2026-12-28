import { expect, test } from "bun:test"
import type { z } from "zod"
import { type ApiFailure, type ApiOperations, type AUTH_EXCHANGES, LAST_EVENTS } from "@beliefloop/contracts/http"
import type * as sdk from "../../../openapi/sdk/index.js"
import * as stream from "../../../openapi/stream"

// Checked by the compiler: the generated types say what the Zod contract says. That they are up to date is checked by
// `bun run docs:api --check`.
type Operations = ApiOperations & typeof AUTH_EXCHANGES
// The generated function itself, not the one of the package that streams.
type Functions = Pick<typeof sdk, keyof Operations>
type Options<K extends keyof Operations> = NonNullable<Parameters<Functions[K]>[0]>
type Answer<K extends keyof Operations> = Awaited<ReturnType<Functions[K]>>

// What takes part in an address is text there, so only the names are compared.
type Names<T> = T extends object ? (string extends keyof T ? never : keyof T) : never
type Given<T, K extends keyof T> = [NonNullable<T[K]>] extends [never] ? undefined : NonNullable<T[K]>
// Two lists of the contract have a fixed length. Zod types them as arrays, and the SDK as tuples, which says more.
type Loose<T> = T extends readonly unknown[] ? Loose<T[number]>[] : T extends object ? { [K in keyof T]: Loose<T[K]> } : T
type Events<T> = T extends { stream: AsyncGenerator<infer Event> } ? Event : T extends { data: infer Data } ? NonNullable<Data> : never
type Refusals<T> = T extends { error: infer Failure } ? NonNullable<Failure> : never

type Contract = {
  [K in keyof Operations]: {
    body: z.input<Operations[K]["body"]>
    params: Operations[K] extends { params: z.ZodType } ? Names<z.input<Operations[K]["params"]>> : never
    query: Names<z.input<Operations[K]["query"]>>
  }
}
type Generated = {
  [K in keyof Operations]: {
    body: Given<Options<K>, "body">
    params: Names<Given<Options<K>, "path">>
    query: Names<Given<Options<K>, "query">>
  }
}
type Answers = { [K in keyof ApiOperations]: Loose<z.output<ApiOperations[K]["response"]>> }
type GeneratedAnswers = { [K in keyof ApiOperations]: Loose<Events<Answer<K>>> }
type GeneratedRefusals = { [K in Exclude<keyof ApiOperations, "askAssistant">]: Refusals<Answer<K>> }
type AllRefusals = { [K in keyof GeneratedRefusals]: z.output<typeof ApiFailure> }

type Fits<A, B> = [A] extends [B] ? true : false
type IsAny<T> = 0 extends 1 & T ? true : false
type Loosened = { [K in keyof ApiOperations]: IsAny<Events<Answer<K>>> extends true ? K : unknown extends Events<Answer<K>> ? K : never }[keyof ApiOperations]

test("the types of the SDK agree with the contract in both directions", () => {
  const requests: [Fits<Contract, Generated>, Fits<Generated, Contract>] = [true, true]
  const answers: [Fits<Answers, GeneratedAnswers>, Fits<GeneratedAnswers, Answers>] = [true, true]
  const refusals: [Fits<AllRefusals, GeneratedRefusals>, Fits<GeneratedRefusals, AllRefusals>] = [true, true]
  const known: [Loosened] extends [never] ? true : false = true
  expect([requests, answers, refusals, known]).toEqual([[true, true], [true, true], [true, true], true])
})

test("the SDK ends a stream with the events that the contract names", () => {
  expect(stream.LAST_EVENTS).toEqual(LAST_EVENTS)
})
