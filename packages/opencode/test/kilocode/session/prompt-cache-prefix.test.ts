import path from "path"
import { expect, setSystemTime } from "bun:test"
import { Effect, Fiber } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { KiloMemory } from "@kilocode/kilo-memory/effect"
import { Agent } from "@/agent/agent"
import * as MCP from "@/mcp"
import { BackgroundJob } from "@/background/job"
import { Command } from "@/command"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Permission } from "@/permission"
import { Question } from "@/question"
import { Session } from "@/session/session"
import { SessionCompaction } from "@/session/compaction"
import { SessionPrompt } from "@/session/prompt"
import { SessionStatus } from "@/session/status"
import { SessionRunState } from "@/session/run-state"
import { SessionDrain } from "@/kilocode/session/drain"
import { Wakeup } from "@/kilocode/wakeup"
import { TestInstance } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"
import { reply, TestLLMServer } from "../../lib/llm-server"
import { noise } from "../fixture/noise-image"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      SessionPrompt.node,
      SessionCompaction.node,
      Session.node,
      SessionProjector.node,
      SessionStatus.node,
      SessionRunState.node,
      SessionDrain.node,
      Agent.node,
      MCP.node,
      BackgroundJob.node,
      Command.node,
      EventV2Bridge.node,
      Permission.node,
      Question.node,
      FSUtil.node,
      Wakeup.node,
      LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
    ]),
  ),
)

// A valid 1x1 PNG, base64 encoded.
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

const setup = Effect.fnUntraced(function* () {
  const llm = yield* TestLLMServer
  const fs = yield* FSUtil.Service
  const instance = yield* TestInstance
  const model = {
    name: "Test Model",
    tool_call: true,
    attachment: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    limit: { context: 100000, output: 10000 },
  }
  yield* fs.writeWithDirs(
    path.join(instance.directory, "opencode.json"),
    JSON.stringify({
      model: "test/test-model",
      small_model: "test/test-model",
      enabled_providers: ["test"],
      formatter: false,
      lsp: false,
      provider: {
        test: {
          name: "Test",
          npm: "@ai-sdk/openai-compatible",
          options: { apiKey: "test-key", baseURL: llm.url },
          models: { "test-model": model },
        },
      },
    }),
  )
  const sessions = yield* Session.Service
  const prompt = yield* SessionPrompt.Service
  const session = yield* sessions.create({ title: "Prompt cache" })
  return { llm, sessions, prompt, instance, session }
})

const isolate = Effect.fnUntraced(function* (directory: string) {
  const config = Global.Path.config
  const data = Global.Path.data
  ;(Global.Path as { config: string }).config = path.join(directory, "global", ".kilo")
  ;(Global.Path as { data: string }).data = path.join(directory, "global")
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      ;(Global.Path as { config: string }).config = config
      ;(Global.Path as { data: string }).data = data
    }),
  )
})

const enable = Effect.fnUntraced(function* (directory: string) {
  return yield* Effect.tryPromise(() => KiloMemory.enable({ ctx: { directory, worktree: directory } }))
})

const add = Effect.fnUntraced(function* (root: string, key: string, text: string) {
  yield* Effect.tryPromise(() => KiloMemory.apply({ root, ops: [{ action: "add", key, text }] }))
})

const bodies = (hits: { body: Record<string, unknown> }[]) => hits.map((hit) => hit.body)

const message = (body: Record<string, unknown>, index: number) => {
  const messages = body.messages
  if (!Array.isArray(messages)) throw new Error("Expected model messages")
  return messages[index] as Record<string, unknown>
}

const system = (body: Record<string, unknown>) => message(body, 0)

const text = (input: Record<string, unknown>) => {
  const content = input.content
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .flatMap((part) => {
      if (typeof part === "string") return [part]
      if (!part || typeof part !== "object") return []
      const value = (part as { text?: unknown }).text
      return typeof value === "string" ? [value] : []
    })
    .join("\n")
}

const occurrences = (input: unknown, value: string) => JSON.stringify(input).split(value).length - 1

const list = (body: Record<string, unknown>) => {
  const items = body.messages
  if (!Array.isArray(items)) throw new Error("Expected model messages")
  return items.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
}

const last = (body: Record<string, unknown>) => {
  const item = list(body).at(-1)
  if (!item) throw new Error("Expected a model message")
  return item
}

const grows = (requests: Record<string, unknown>[]) => {
  for (const [index, body] of requests.slice(1).entries()) {
    const previous = list(requests[index])
    expect(list(body).slice(0, previous.length)).toEqual(previous)
  }
}

const agents = Effect.fnUntraced(function* (directory: string, value: string) {
  const fs = yield* FSUtil.Service
  yield* fs.writeWithDirs(path.join(directory, "AGENTS.md"), value)
})

it.instance(
  "keeps the env shell line when a synthetic prompt has no editor context",
  Effect.gen(function* () {
    const run = yield* setup()
    yield* run.llm.push(reply().text("one").stop(), reply().text("two").stop())
    yield* run.prompt.prompt({
      sessionID: run.session.id,
      editorContext: { shell: "/bin/fish" },
      parts: [{ type: "text", text: "first" }],
    })
    yield* run.prompt.prompt({
      sessionID: run.session.id,
      parts: [{ type: "text", text: '<task id="x" state="completed">done</task>', synthetic: true }],
    })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(2)
    const [first, second] = requests.map(system)
    expect(second).toEqual(first)
    expect(JSON.stringify(first)).toContain("Default shell: /bin/fish")
  }),
  30_000,
)

it.instance(
  "keeps memory out of the system prompt and byte-stable across steps",
  Effect.gen(function* () {
    const run = yield* setup()
    yield* isolate(run.instance.directory)
    const memory = yield* enable(run.instance.directory)
    yield* add(memory.root, "repo_fact", "Use the CLI package test runner.")
    yield* run.llm.push(
      reply().tool("glob", { pattern: "*.json" }),
      reply().text("done").stop(),
      reply().text("again").stop(),
    )
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "first" }] })
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "second" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(3)
    const users = requests.map((body) => message(body, 1))
    for (const body of requests) {
      expect(JSON.stringify(system(body))).not.toContain("kilo-memory-v1")
      const user = text(message(body, 1))
      expect(user.startsWith("<kilo_memory>")).toBe(true)
      expect(user).toContain("repo_fact")
      expect(occurrences(message(body, 1), "<kilo_memory>")).toBe(1)
    }
    for (const user of users.slice(1)) expect(user).toEqual(users[0])
  }),
  30_000,
)

it.instance(
  "keeps system and tools identical across sessions when memory changes",
  Effect.gen(function* () {
    const run = yield* setup()
    yield* isolate(run.instance.directory)
    const memory = yield* enable(run.instance.directory)
    yield* add(memory.root, "repo_fact", "Use the CLI package test runner.")
    yield* run.llm.push(reply().text("one").stop(), reply().text("two").stop())
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "first" }] })
    yield* add(memory.root, "second_fact", "Prefer compact tables.")
    const next = yield* run.sessions.create({ title: "Prompt cache two" })
    yield* run.prompt.prompt({ sessionID: next.id, parts: [{ type: "text", text: "second" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(2)
    expect(system(requests[1])).toEqual(system(requests[0]))
    expect(requests[1].tools).toEqual(requests[0].tools)
    expect(text(message(requests[1], 1))).toContain("second_fact")
  }),
  30_000,
)

it.instance(
  "keeps the system prompt identical when the date changes",
  Effect.gen(function* () {
    const run = yield* setup()
    yield* Effect.addFinalizer(() => Effect.sync(() => setSystemTime()))
    yield* run.llm.push(reply().text("one").stop(), reply().text("two").stop())
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "first" }] })
    const next = new Date(Date.now() + 24 * 60 * 60 * 1000)
    setSystemTime(next)
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "second" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(2)
    expect(system(requests[1])).toEqual(system(requests[0]))
    expect(text(message(requests[1], 3))).toContain(`Message time: ${next.toISOString().slice(0, 10)}T`)
  }),
  30_000,
)

it.instance(
  "keeps the system prompt and announces a changed AGENTS.md once",
  Effect.gen(function* () {
    const run = yield* setup()
    yield* agents(run.instance.directory, "rule one")
    yield* run.llm.push(
      reply().text("one").stop(),
      reply().tool("glob", { pattern: "*.json" }),
      reply().text("two").stop(),
      reply().text("three").stop(),
    )
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "first" }] })
    yield* agents(run.instance.directory, "rule two")
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "second" }] })
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "third" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(4)
    for (const body of requests) expect(system(body)).toEqual(system(requests[0]))
    expect(text(system(requests[0]))).toContain("rule one")
    grows(requests)
    const second = last(requests[1])
    expect(occurrences(text(second), "<instructions_update>")).toBe(1)
    expect(text(second)).toContain(path.join(run.instance.directory, "AGENTS.md"))
    expect(text(second)).not.toContain("rule two")
    expect(text(last(requests[0]))).not.toContain("<instructions_update>")
    expect(text(last(requests[3]))).not.toContain("<instructions_update>")
  }),
  30_000,
)

it.instance(
  "keeps the system prompt when AGENTS.md changes in the middle of a turn",
  Effect.gen(function* () {
    const run = yield* setup()
    yield* agents(run.instance.directory, "rule one")
    const gate = Promise.withResolvers<void>()
    yield* run.llm.push(reply().wait(gate.promise).tool("glob", { pattern: "*.json" }), reply().text("done").stop())
    const active = yield* Effect.forkChild(
      run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "first" }] }),
    )
    yield* run.llm.wait(1)
    yield* agents(run.instance.directory, "rule two")
    gate.resolve()
    yield* Fiber.join(active)
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(2)
    expect(text(system(requests[0]))).toContain("rule one")
    expect(system(requests[1])).toEqual(system(requests[0]))
    expect(JSON.stringify(requests)).not.toContain("<instructions_update>")
  }),
  30_000,
)

it.instance(
  "announces when AGENTS.md matches the system prompt again",
  Effect.gen(function* () {
    const run = yield* setup()
    yield* agents(run.instance.directory, "rule one")
    yield* run.llm.push(reply().text("one").stop(), reply().text("two").stop(), reply().text("three").stop())
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "first" }] })
    yield* agents(run.instance.directory, "rule two")
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "second" }] })
    yield* agents(run.instance.directory, "rule one")
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "third" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(3)
    for (const body of requests) expect(system(body)).toEqual(system(requests[0]))
    expect(text(last(requests[2]))).toContain("match the system prompt again")
    grows(requests)
  }),
  30_000,
)

it.instance(
  "rebuilds the system prompt when the list of instruction files changes",
  Effect.gen(function* () {
    const run = yield* setup()
    const fs = yield* FSUtil.Service
    yield* agents(run.instance.directory, "rule one")
    yield* run.llm.push(reply().text("one").stop(), reply().text("two").stop())
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "first" }] })
    yield* fs.remove(path.join(run.instance.directory, "AGENTS.md"))
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "second" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(2)
    expect(text(system(requests[0]))).toContain("rule one")
    expect(text(system(requests[1]))).not.toContain("rule one")
    expect(JSON.stringify(requests[1])).not.toContain("<instructions_update>")
  }),
  30_000,
)

it.instance(
  "takes the current AGENTS.md after compaction",
  Effect.gen(function* () {
    const run = yield* setup()
    const compaction = yield* SessionCompaction.Service
    yield* agents(run.instance.directory, "rule one")
    yield* run.llm.push(
      reply().text("one").stop(),
      reply().text("two").stop(),
      reply().text("summary").stop(),
      reply().text("three").stop(),
    )
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "first" }] })
    yield* agents(run.instance.directory, "rule two")
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "second" }] })
    yield* compaction.create({
      sessionID: run.session.id,
      agent: "code",
      model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test-model") },
      auto: false,
    })
    yield* run.prompt.loop({ sessionID: run.session.id })
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "third" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(4)
    expect(text(system(requests[1]))).toContain("rule one")
    expect(occurrences(text(last(requests[1])), "<instructions_update>")).toBe(1)
    expect(text(system(requests[3]))).toContain("rule two")
    expect(text(system(requests[3]))).not.toContain("rule one")
    expect(JSON.stringify(requests[3])).not.toContain("<instructions_update>")
  }),
  30_000,
)

it.instance(
  "keeps an image sent after compaction when the next messages arrive",
  Effect.gen(function* () {
    const run = yield* setup()
    const compaction = yield* SessionCompaction.Service
    const shot = path.join(run.instance.directory, "shot.png")
    const url = "data:image/png;base64," + PIXEL
    yield* run.llm.push(
      reply().text("one").stop(),
      reply().text("summary").stop(),
      reply().text("two").stop(),
      reply().tool("read", { filePath: shot }),
      reply().text("three").stop(),
      reply().text("four").stop(),
    )
    yield* run.prompt.prompt({
      sessionID: run.session.id,
      parts: [
        { type: "text", text: "first" },
        { type: "file", mime: "image/png", filename: "old.png", url },
      ],
    })
    yield* compaction.create({
      sessionID: run.session.id,
      agent: "code",
      model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test-model") },
      auto: false,
    })
    yield* run.prompt.loop({ sessionID: run.session.id })
    yield* Effect.promise(() => Bun.write(shot, Buffer.from(PIXEL, "base64")))
    yield* run.prompt.prompt({
      sessionID: run.session.id,
      parts: [{ type: "file", mime: "image/png", filename: "new.png", url }],
    })
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "third" }] })
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "fourth" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(6)
    const after = requests.slice(2)
    grows(after)
    expect(occurrences(after[0], "data:image/png;base64")).toBe(1)
    expect(occurrences(after.at(-1), "data:image/png;base64")).toBe(2)
  }),
  30_000,
)

// Base64 sizes of the JPEG images in a request. The data URL ends at the closing quote of its JSON string.
const jpegs = (body: Record<string, unknown> | undefined) =>
  [...JSON.stringify(body).matchAll(/data:image\/jpeg;base64,([^"]+)/g)].map((match) => match[1].length)

it.instance(
  "keeps several heavy screenshots after compaction",
  Effect.gen(function* () {
    const run = yield* setup()
    const compaction = yield* SessionCompaction.Service
    const shots = yield* Effect.promise(() => Promise.all([500, 510, 520].map((size) => noise(size, size, () => 255))))
    yield* run.llm.push(
      reply().text("one").stop(),
      reply().text("summary").stop(),
      reply().text("two").stop(),
      reply().text("three").stop(),
      reply().text("four").stop(),
      reply().text("five").stop(),
    )
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "first" }] })
    yield* compaction.create({
      sessionID: run.session.id,
      agent: "code",
      model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test-model") },
      auto: false,
    })
    yield* run.prompt.loop({ sessionID: run.session.id })
    for (const [index, data] of shots.entries()) {
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        parts: [
          { type: "file", mime: "image/png", filename: `shot-${index}.png`, url: `data:image/png;base64,${data}` },
        ],
      })
    }
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "done" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(6)
    const after = requests.slice(2)
    grows(after)
    expect(occurrences(requests.at(-1), "data:image/jpeg;base64")).toBe(3)
    // Three heavy screenshots are about 1.46 million characters as JPEG: above the old 500 KB budget, below the new one.
    const stored = jpegs(requests.at(-1)).reduce((sum, size) => sum + size, 0)
    expect(stored).toBeGreaterThan(500_000)
    expect(stored).toBeLessThan(2_000_000)
  }),
  30_000,
)

it.instance(
  "brings an image back when its compaction is undone",
  Effect.gen(function* () {
    const run = yield* setup()
    const compaction = yield* SessionCompaction.Service
    const url = "data:image/png;base64," + PIXEL
    yield* run.llm.push(
      reply().text("one").stop(),
      reply().text("summary").stop(),
      reply().text("two").stop(),
      reply().text("three").stop(),
    )
    yield* run.prompt.prompt({
      sessionID: run.session.id,
      parts: [
        { type: "text", text: "first" },
        { type: "file", mime: "image/png", filename: "old.png", url },
      ],
    })
    yield* compaction.create({
      sessionID: run.session.id,
      agent: "code",
      model: { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test-model") },
      auto: false,
    })
    yield* run.prompt.loop({ sessionID: run.session.id })
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "second" }] })
    const messages = yield* run.sessions.messages({ sessionID: run.session.id })
    const marker = messages.find(
      (msg) => msg.info.role === "user" && msg.parts.some((part) => part.type === "compaction"),
    )
    if (!marker) throw new Error("Expected the compaction marker")
    const summary = messages.find(
      (msg) => msg.info.role === "assistant" && msg.info.summary === true && msg.info.parentID === marker.info.id,
    )
    if (!summary) throw new Error("Expected the summary of the compaction")
    // Undo as the extension does: the summary first, then the marker.
    yield* run.sessions.removeMessage({ sessionID: run.session.id, messageID: summary.info.id })
    yield* run.sessions.removeMessage({ sessionID: run.session.id, messageID: marker.info.id })
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "third" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(4)
    expect(occurrences(requests[2], "data:image/png;base64")).toBe(0)
    grows([requests[0], requests[3]])
    expect(occurrences(requests[3], "data:image/png;base64")).toBe(1)
  }),
  30_000,
)
