import path from "path"
import { expect, setSystemTime } from "bun:test"
import { Effect } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { KiloMemory } from "@kilocode/kilo-memory/effect"
import { Agent } from "@/agent/agent"
import * as MCP from "@/mcp"
import { BackgroundJob } from "@/background/job"
import { Command } from "@/command"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Permission } from "@/permission"
import { Question } from "@/question"
import { Session } from "@/session/session"
import { SessionPrompt } from "@/session/prompt"
import { SessionStatus } from "@/session/status"
import { SessionRunState } from "@/session/run-state"
import { SessionDrain } from "@/kilocode/session/drain"
import { Wakeup } from "@/kilocode/wakeup"
import { TestInstance } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"
import { reply, TestLLMServer } from "../../lib/llm-server"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      SessionPrompt.node,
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
