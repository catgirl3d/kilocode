import { expect, test } from "bun:test"
import { Effect } from "effect"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import type { Provider } from "@/provider/provider"
import { KiloPrunePolicy } from "@/kilocode/session/prune-policy"
import { KiloPrunePolicyV1 } from "@/kilocode/session/prune-policy-v1"
import type { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { ProviderTest } from "../../fake/provider"
import { reply } from "../../lib/llm-server"
import { bodies, grows, it, list, setup } from "../lib/session-requests"

type Run = Effect.Success<ReturnType<typeof setup>>

const LIMIT = 1_250_000
const HOUR = 60 * 60 * 1000
const CLEARED = "[Old tool result content cleared]"
const OUTPUT = 80_000
const PROVIDER = ProviderV2.ID.make("test")
const MODEL = ModelV2.ID.make("test-model")
const OTHER = ModelV2.ID.make("other-model")
const TOKENS = { input: 1000, output: 10, reasoning: 0, cache: { read: 0, write: 0 } }
const EMPTY = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

const NOW = 1_800_000_000_000
const here: KiloPrunePolicy.Request = { provider: "test", model: "test-model", at: NOW }
const past = (ms: number, extra: Partial<KiloPrunePolicy.Request> = {}): KiloPrunePolicy.Request => ({
  provider: "test",
  model: "test-model",
  at: NOW - ms,
  ...extra,
})

const minimum = (input: { bytes?: number; strict?: boolean; previous?: KiloPrunePolicy.Request } = {}) =>
  KiloPrunePolicy.minimum({
    bytes: input.bytes ?? 1_000,
    limit: LIMIT,
    strict: input.strict ?? false,
    current: here,
    previous: input.previous,
  })

test("a warm cache keeps the 75k minimum", () => {
  expect(minimum({ previous: past(1000) })).toBe(75_000)
})

test("a chat without an earlier request keeps the 75k minimum", () => {
  expect(minimum()).toBe(75_000)
})

test("an hour without requests loses the cache", () => {
  expect(minimum({ previous: past(HOUR) })).toBe(20_000)
  expect(minimum({ previous: past(HOUR - 1) })).toBe(75_000)
})

test("a model switch loses the cache", () => {
  expect(minimum({ previous: past(1000, { model: "other-model" }) })).toBe(20_000)
})

test("the same model id on another provider loses the cache", () => {
  expect(minimum({ previous: past(1000, { provider: "other" }) })).toBe(20_000)
})

test("a request above 2 MB has to shrink", () => {
  expect(minimum({ bytes: 2_000_000 })).toBe(75_000)
  expect(minimum({ bytes: 2_000_001 })).toBe(20_000)
})

test("a strict model is cleared only above the limit", () => {
  expect(minimum({ strict: true, bytes: LIMIT })).toBeUndefined()
  expect(minimum({ strict: true, bytes: LIMIT + 1 })).toBe(20_000)
  expect(minimum({ strict: true, previous: past(24 * HOUR, { model: "other-model" }) })).toBeUndefined()
})

const MINUTE = 60 * 1000
const SESSION = SessionID.make("ses_policy")
const CURRENT = ProviderTest.model()
const NEUTRAL = ModelV2.ID.make("neutral-model")
const KILO_AUTO = ModelV2.ID.make("kilo-auto/frontier")

/** One assistant message. Defaults: the current model, a minute ago, tokens of a request. */
const assistant = (
  input: {
    modelID?: ModelV2.ID
    providerID?: ProviderV2.ID
    tokens?: MessageV2.Assistant["tokens"]
    summary?: boolean
    time?: MessageV2.Assistant["time"]
  } = {},
): MessageV2.WithParts => {
  const created = Date.now() - MINUTE
  return {
    info: {
      id: MessageID.ascending(),
      sessionID: SESSION,
      role: "assistant",
      parentID: MessageID.ascending(),
      modelID: input.modelID ?? CURRENT.id,
      providerID: input.providerID ?? CURRENT.providerID,
      mode: "code",
      agent: "code",
      path: { cwd: "/project", root: "/project" },
      cost: 0,
      tokens: input.tokens ?? TOKENS,
      time: input.time ?? { created, completed: created },
      finish: "stop",
      summary: input.summary,
    },
    parts: [],
  }
}

const policy = (input: { model?: Provider.Model; msgs: MessageV2.WithParts[]; bytes?: number }) =>
  KiloPrunePolicyV1.minimum({
    model: input.model ?? CURRENT,
    msgs: input.msgs,
    bytes: input.bytes ?? 1_000,
    limit: LIMIT,
  })

const aDayAgo = () => [assistant({ time: { created: Date.now() - 24 * HOUR, completed: Date.now() - 24 * HOUR } })]

test("a request of the same model a minute ago keeps the 75k minimum", () => {
  expect(policy({ msgs: [assistant()] })).toBe(75_000)
})

test("a compaction summary of another model is not a request", () => {
  const now = Date.now()
  const msgs = [
    assistant({ time: { created: now - MINUTE, completed: now - MINUTE } }),
    assistant({ summary: true, modelID: OTHER, time: { created: now - 1000, completed: now - 1000 } }),
  ]
  expect(policy({ msgs })).toBe(75_000)
})

test("array order is not chronological", () => {
  const now = Date.now()
  const msgs = [
    assistant(),
    assistant({ modelID: OTHER, time: { created: now - 3 * HOUR, completed: now - 3 * HOUR } }),
  ]
  expect(policy({ msgs })).toBe(75_000)
})

test("a step that started two hours ago counts from its start", () => {
  const now = Date.now()
  expect(policy({ msgs: [assistant({ time: { created: now - 2 * HOUR, completed: now } })] })).toBe(20_000)
})

test("cached tokens alone count as a request", () => {
  const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 5000, write: 0 } }
  expect(policy({ msgs: [assistant({ modelID: OTHER, tokens })] })).toBe(20_000)
})

test("a strict model with a Claude family is cleared only above the limit", () => {
  const model = ProviderTest.model({
    id: NEUTRAL,
    family: "claude-opus",
    api: { id: NEUTRAL, url: "https://example.com", npm: "@ai-sdk/openai" },
  })
  expect(policy({ model, msgs: aDayAgo() })).toBeUndefined()
})

test("a strict model with a Claude api id in upper case is cleared only above the limit", () => {
  const model = ProviderTest.model({
    id: NEUTRAL,
    api: { id: ModelV2.ID.make("Claude-Haiku-5"), url: "https://example.com", npm: "@ai-sdk/openai" },
  })
  expect(policy({ model, msgs: aDayAgo() })).toBeUndefined()
})

test("a kilo-auto model is strict", () => {
  const model = ProviderTest.model({
    id: KILO_AUTO,
    api: { id: KILO_AUTO, url: "https://example.com", npm: "@ai-sdk/openai" },
  })
  expect(policy({ model, msgs: aDayAgo() })).toBeUndefined()
})

const cleared = (body: Record<string, unknown>) =>
  list(body).filter((item) => item.role === "tool" && JSON.stringify(item).includes(CLEARED)).length

/** Stores one user turn with `steps` completed steps. Each step has one unique bash output of 20k tokens. */
const seed = Effect.fnUntraced(function* (run: Run, input: { steps: number; age?: number; model?: string }) {
  const base = Date.now() - (input.age ?? 0)
  const user = yield* run.sessions.updateMessage({
    id: MessageID.ascending(),
    sessionID: run.session.id,
    role: "user",
    agent: "code",
    model: { providerID: PROVIDER, modelID: MODEL },
    time: { created: base - (input.steps + 2) * 1000 },
  })
  yield* run.sessions.updatePart({
    id: PartID.ascending(),
    sessionID: run.session.id,
    messageID: user.id,
    type: "text",
    text: "Start the task",
  })
  for (const index of Array.from({ length: input.steps }, (_, n) => n)) {
    const created = base - (input.steps + 1 - index) * 1000
    const last = index === input.steps - 1
    const message = yield* run.sessions.updateMessage({
      id: MessageID.ascending(),
      sessionID: run.session.id,
      parentID: user.id,
      role: "assistant",
      agent: "code",
      mode: "code",
      modelID: last && input.model ? ModelV2.ID.make(input.model) : MODEL,
      providerID: PROVIDER,
      path: { cwd: run.instance.directory, root: run.instance.directory },
      cost: 0,
      tokens: TOKENS,
      time: { created, completed: created },
      finish: "tool-calls",
    })
    yield* run.sessions.updatePart({
      id: PartID.ascending(),
      sessionID: run.session.id,
      messageID: message.id,
      type: "tool",
      tool: "bash",
      callID: crypto.randomUUID(),
      state: {
        status: "completed",
        input: { command: "pwd" },
        output: String(index).repeat(OUTPUT),
        title: "result",
        metadata: {},
        time: { start: created, end: created },
      },
    })
  }
  return user
})

/** One more assistant message after the steps: no tokens, so it is not a request, and another model wrote it. */
const answer = Effect.fnUntraced(function* (run: Run, parentID: MessageID) {
  const now = Date.now()
  const message = yield* run.sessions.updateMessage({
    id: MessageID.ascending(),
    sessionID: run.session.id,
    parentID,
    role: "assistant",
    agent: "code",
    mode: "code",
    modelID: OTHER,
    providerID: PROVIDER,
    path: { cwd: run.instance.directory, root: run.instance.directory },
    cost: 0,
    tokens: EMPTY,
    time: { created: now, completed: now },
    finish: "stop",
  })
  yield* run.sessions.updatePart({
    id: PartID.ascending(),
    sessionID: run.session.id,
    messageID: message.id,
    type: "text",
    text: "Answer from another model",
  })
})

/** Sends one more message and returns every request the model has received so far. */
const ask = Effect.fnUntraced(function* (run: Run) {
  yield* run.llm.push(reply().text("answer").stop())
  yield* run.prompt.prompt({ sessionID: run.session.id, agent: "code", parts: [{ type: "text", text: "next" }] })
  return bodies(yield* run.llm.hits)
})

it.instance(
  "clears about 75k tokens at once while the cache is warm, even when the request is small",
  Effect.gen(function* () {
    const run = yield* setup({ compaction: { auto: false } })
    yield* seed(run, { steps: 8 })

    const first = yield* ask(run)
    expect(first).toHaveLength(1)
    expect(Buffer.byteLength(JSON.stringify(first[0]))).toBeLessThan(1_250_000)
    expect(cleared(first[0])).toBe(4)

    const second = yield* ask(run)
    expect(second).toHaveLength(2)
    grows(second)
    expect(cleared(second[1])).toBe(4)
  }),
  60_000,
)

it.instance(
  "keeps the outputs while only about 60k tokens can go and the cache is warm",
  Effect.gen(function* () {
    const run = yield* setup({ compaction: { auto: false } })
    yield* seed(run, { steps: 7 })

    const requests = yield* ask(run)

    expect(cleared(requests[0])).toBe(0)
  }),
  60_000,
)

it.instance(
  "clears about 20k tokens per output after two hours without requests",
  Effect.gen(function* () {
    const run = yield* setup({ compaction: { auto: false } })
    yield* seed(run, { steps: 7, age: 2 * HOUR })

    const requests = yield* ask(run)

    expect(cleared(requests[0])).toBe(3)
  }),
  60_000,
)

it.instance(
  "clears about 20k tokens per output after a model switch",
  Effect.gen(function* () {
    const run = yield* setup({ compaction: { auto: false } })
    yield* seed(run, { steps: 7, model: "other-model" })

    const requests = yield* ask(run)

    expect(cleared(requests[0])).toBe(3)
  }),
  60_000,
)

it.instance(
  "ignores an answer without tokens when it looks for the last request",
  Effect.gen(function* () {
    const run = yield* setup({ compaction: { auto: false } })
    const user = yield* seed(run, { steps: 6 })
    yield* answer(run, user.id)

    const requests = yield* ask(run)

    expect(cleared(requests[0])).toBe(0)
  }),
  60_000,
)

it.instance(
  "does not clear Claude outputs below the 1.25 MB limit",
  Effect.gen(function* () {
    const run = yield* setup({ compaction: { auto: false } }, { id: "claude-opus-5-5" })
    yield* seed(run, { steps: 8 })

    const requests = yield* ask(run)

    expect(cleared(requests[0])).toBe(0)
  }),
  60_000,
)

it.instance(
  "does not clear Claude outputs below the 1.25 MB limit even after two hours",
  Effect.gen(function* () {
    const run = yield* setup({ compaction: { auto: false } }, { id: "claude-opus-5-5" })
    yield* seed(run, { steps: 8, age: 2 * HOUR })

    const requests = yield* ask(run)

    expect(cleared(requests[0])).toBe(0)
  }),
  60_000,
)

it.instance(
  "does not clear anything when pruning is disabled",
  Effect.gen(function* () {
    const run = yield* setup({ compaction: { auto: false, prune: false } })
    yield* seed(run, { steps: 8 })

    const requests = yield* ask(run)

    expect(cleared(requests[0])).toBe(0)
  }),
  60_000,
)
