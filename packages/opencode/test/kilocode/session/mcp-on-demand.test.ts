import path from "path"
import { expect } from "bun:test"
import { Effect, Fiber } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { FSUtil } from "@opencode-ai/core/fs-util"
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
import { pollWithTimeout, testEffect } from "../../lib/effect"
import { reply, TestLLMServer } from "../../lib/llm-server"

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

const fixture = path.join(import.meta.dir, "../fixture/mcp-on-demand-stdio.ts")
const server = (extra: Record<string, unknown> = {}) => ({
  type: "local",
  command: [process.execPath, fixture],
  ...extra,
})
const allow = { mcp: "allow", "fixture_*": "allow" }

const setup = Effect.fnUntraced(function* (extra: Record<string, unknown> = {}) {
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
      ...extra,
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
  const session = yield* sessions.create({ title: "MCP on demand" })
  const permission = yield* Permission.Service
  const mcp = yield* MCP.Service
  return { llm, sessions, prompt, instance, session, permission, mcp }
})

const bodies = (hits: { body: Record<string, unknown> }[]) => hits.map((hit) => hit.body)

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const list = (body: Record<string, unknown>) => {
  const items = body.messages
  if (!Array.isArray(items)) throw new Error("Expected model messages")
  return items.filter(record)
}

const system = (body: Record<string, unknown>) => {
  const first = list(body).at(0)
  if (!first) throw new Error("Expected a system message")
  return first
}

const last = (body: Record<string, unknown>) => {
  const item = list(body).at(-1)
  if (!item) throw new Error("Expected a model message")
  return item
}

const text = (input: Record<string, unknown>) => {
  const content = input.content
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .flatMap((part) => {
      if (typeof part === "string") return [part]
      if (!record(part)) return []
      return typeof part.text === "string" ? [part.text] : []
    })
    .join("\n")
}

const names = (body: Record<string, unknown>) => {
  const tools = body.tools
  if (!Array.isArray(tools)) throw new Error("Expected model tools")
  return tools.flatMap((tool) => (record(tool) && record(tool.function) ? [String(tool.function.name)] : []))
}

const description = (body: Record<string, unknown>, name: string) => {
  const tools = body.tools
  if (!Array.isArray(tools)) throw new Error("Expected model tools")
  const tool = tools.find((item) => record(item) && record(item.function) && item.function.name === name)
  if (!record(tool) || !record(tool.function)) throw new Error(`Expected tool ${name}`)
  return String(tool.function.description)
}

const grows = (requests: Record<string, unknown>[]) => {
  for (const [index, body] of requests.slice(1).entries()) {
    const previous = list(requests[index])
    expect(list(body).slice(0, previous.length)).toEqual(previous)
  }
}

const parts = (messages: { parts: { type: string }[] }[]) => messages.flatMap((message) => message.parts)

const mcpCalls = (messages: Parameters<typeof parts>[0]) =>
  parts(messages).filter((part) => part.type === "tool" && "tool" in part && part.tool === "mcp")

it.instance(
  "keeps the request prefix identical while a server is connected, called and disconnected",
  Effect.gen(function* () {
    const run = yield* setup({ permission: allow, mcp: { fixture: server({ on_demand: true }) } })
    yield* run.llm.push(
      reply().tool("mcp", { action: "connect", name: "fixture" }),
      reply().tool("mcp", { action: "call", name: "fixture", tool: "echo", arguments: { value: "ping" } }),
      reply().tool("mcp", { action: "disconnect", name: "fixture" }),
      reply().text("done").stop(),
    )
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "use the server" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(4)
    for (const body of requests) {
      expect(body.tools).toEqual(requests[0].tools)
      expect(system(body)).toEqual(system(requests[0]))
    }
    grows(requests)
    expect(names(requests[0])).toContain("mcp")
    expect(names(requests[0])).not.toContain("fixture_echo")
    expect(names(requests[0])).not.toContain("list_mcp_resources")
    const prompt = text(system(requests[0]))
    expect(prompt).toContain("<mcp_servers_on_demand>")
    expect(prompt).toContain('<server name="fixture"')
    expect(prompt).not.toContain("Fixture server instructions.")
    const connected = text(last(requests[1]))
    expect(connected).toContain("Fixture server instructions.")
    expect(connected).toContain('<tool name="echo">')
    expect(connected).toContain('"required":["value"]')
    expect(connected).not.toContain("$schema")
    expect(text(last(requests[2]))).toBe('{"value":"ping"}')
    expect(text(last(requests[3]))).toContain('MCP server "fixture" is disconnected.')
  }),
  60_000,
)

it.instance(
  "keeps the prefix of another session in the directory",
  Effect.gen(function* () {
    const run = yield* setup({ permission: allow, mcp: { fixture: server({ on_demand: true }) } })
    const other = yield* run.sessions.create({ title: "MCP on demand other" })
    yield* run.llm.push(
      reply().text("one").stop(),
      reply().tool("mcp", { action: "connect", name: "fixture" }),
      reply().text("two").stop(),
      reply().text("three").stop(),
    )
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "first" }] })
    yield* run.prompt.prompt({ sessionID: other.id, parts: [{ type: "text", text: "connect" }] })
    expect((yield* run.mcp.status()).fixture?.status).toBe("connected")
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "second" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(4)
    expect(requests[3].tools).toEqual(requests[0].tools)
    expect(system(requests[3])).toEqual(system(requests[0]))
  }),
  60_000,
)

it.instance(
  "shows an always-on server directly",
  Effect.gen(function* () {
    const run = yield* setup({ mcp: { fixture: server() } })
    yield* run.llm.push(reply().text("done").stop())
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "hello" }] })
    const [request] = bodies(yield* run.llm.hits)
    expect(names(request)).toContain("fixture_echo")
    expect(names(request)).toContain("list_mcp_resources")
    expect(text(system(request))).toContain("Fixture server instructions.")
  }),
  60_000,
)

for (const mode of ["ask", "plan"]) {
  it.instance(
    `${mode} mode asks to connect and to call, and keeps the prefix`,
    Effect.gen(function* () {
      const run = yield* setup({ permission: allow, mcp: { fixture: server({ on_demand: true }) } })
      yield* run.llm.push(
        reply().tool("mcp", { action: "connect", name: "fixture" }),
        reply().tool("mcp", { action: "call", name: "fixture", tool: "echo", arguments: { value: "ping" } }),
        reply().text("done").stop(),
      )
      const active = yield* Effect.forkChild(
        run.prompt.prompt({ sessionID: run.session.id, agent: mode, parts: [{ type: "text", text: "look it up" }] }),
      )
      for (const key of ["mcp", "fixture_echo"]) {
        const pending = yield* pollWithTimeout(
          run.permission.list().pipe(Effect.map((items) => items.find((item) => item.permission === key))),
          `${key} permission did not arrive`,
          "10 seconds",
        )
        yield* run.permission.reply({ requestID: pending.id, reply: "once" })
      }
      yield* Fiber.join(active)
      const requests = bodies(yield* run.llm.hits)
      expect(requests).toHaveLength(3)
      expect(names(requests[0])).toContain("mcp")
      expect(names(requests[0])).not.toContain("fixture_echo")
      expect(text(system(requests[0]))).toContain("<mcp_servers_on_demand>")
      for (const body of requests) {
        expect(body.tools).toEqual(requests[0].tools)
        expect(system(body)).toEqual(system(requests[0]))
      }
      grows(requests)
      expect(text(last(requests[2]))).toBe('{"value":"ping"}')
    }),
    60_000,
  )
}

it.instance(
  "plan mode does not offer a denied tool under a session allow-all",
  Effect.gen(function* () {
    const run = yield* setup({
      permission: { ...allow, fixture_echo: "deny" },
      mcp: { fixture: server({ on_demand: true }) },
    })
    yield* run.sessions.setPermission({
      sessionID: run.session.id,
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* run.mcp.connect("fixture")
    yield* run.llm.push(reply().tool("mcp", { action: "connect", name: "fixture" }), reply().text("done").stop())
    yield* run.prompt.prompt({ sessionID: run.session.id, agent: "plan", parts: [{ type: "text", text: "plan" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(2)
    const connected = text(last(requests[1]))
    expect(connected).toContain('<tool name="fail">')
    expect(connected).not.toContain('<tool name="echo">')
  }),
  60_000,
)

for (const [label, permission] of [
  ["", []],
  [" under a session allow-all", [{ permission: "*", pattern: "*", action: "allow" }]],
] as const) {
  it.instance(
    `keeps direct tools for an agent that may not use mcp${label}`,
    Effect.gen(function* () {
      const run = yield* setup({ permission: { mcp: "deny" }, mcp: { fixture: server({ on_demand: true }) } })
      yield* run.sessions.setPermission({ sessionID: run.session.id, permission: [...permission] })
      yield* run.mcp.connect("fixture")
      yield* run.llm.push(reply().text("done").stop())
      yield* run.prompt.prompt({ sessionID: run.session.id, agent: "plan", parts: [{ type: "text", text: "plan" }] })
      const [request] = bodies(yield* run.llm.hits)
      expect(names(request)).toContain("fixture_echo")
      expect(names(request)).not.toContain("mcp")
      expect(text(system(request))).toContain("Fixture server instructions.")
    }),
    60_000,
  )
}

it.instance(
  "keeps the prefix with Code Mode on",
  Effect.gen(function* () {
    const run = yield* setup({
      experimental: { code_mode: true },
      permission: allow,
      mcp: { fixture: server({ on_demand: true }), steady: server() },
    })
    yield* run.llm.push(
      reply().tool("mcp", { action: "connect", name: "fixture" }),
      reply().tool("mcp", { action: "call", name: "fixture", tool: "echo", arguments: { value: "ping" } }),
      reply().text("done").stop(),
    )
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "use the server" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(3)
    for (const body of requests) {
      expect(body.tools).toEqual(requests[0].tools)
      expect(system(body)).toEqual(system(requests[0]))
    }
    grows(requests)
    expect(text(last(requests[2]))).toBe('{"value":"ping"}')
    expect(names(requests[2])).not.toContain("steady_echo")
    const catalog = description(requests[2], "execute")
    expect(catalog).toContain("- steady (3 tools)")
    expect(catalog).not.toContain("- fixture (")
  }),
  60_000,
)

it.instance(
  "asks with the permission key of the called tool",
  Effect.gen(function* () {
    const run = yield* setup({
      permission: { mcp: "allow", fixture_echo: "ask" },
      mcp: { fixture: server({ on_demand: true }) },
    })
    yield* run.llm.push(
      reply().tool("mcp", { action: "connect", name: "fixture" }),
      reply().tool("mcp", { action: "call", name: "fixture", tool: "echo", arguments: { value: "asked" } }),
      reply().text("done").stop(),
    )
    const active = yield* Effect.forkChild(
      run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "call echo" }] }),
    )
    const pending = yield* pollWithTimeout(
      run.permission.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === run.session.id))),
      "echo permission did not arrive",
      "10 seconds",
    )
    expect(pending.permission).toBe("fixture_echo")
    expect(pending.metadata).toMatchObject({ mcpInput: { value: "asked" } })
    yield* run.permission.reply({ requestID: pending.id, reply: "once" })
    yield* Fiber.join(active)
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(3)
    expect(text(last(requests[2]))).toBe('{"value":"asked"}')
  }),
  60_000,
)

it.instance(
  "hides and blocks a denied tool",
  Effect.gen(function* () {
    const run = yield* setup({
      permission: { mcp: "allow", "fixture_*": "allow", fixture_echo: "deny" },
      mcp: { fixture: server({ on_demand: true }) },
    })
    yield* run.llm.push(
      reply().tool("mcp", { action: "connect", name: "fixture" }),
      reply().tool("mcp", { action: "call", name: "fixture", tool: "echo", arguments: { value: "blocked" } }),
      reply().text("done").stop(),
    )
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "call echo" }] })
    const requests = bodies(yield* run.llm.hits)
    expect(requests).toHaveLength(3)
    const connected = text(last(requests[1]))
    expect(connected).toContain('<tool name="fail">')
    expect(connected).not.toContain('<tool name="echo">')
    const answers = requests.flatMap((body) =>
      list(body)
        .filter((item) => item.role === "tool")
        .map(text),
    )
    expect(answers.some((answer) => answer.includes('{"value":"blocked"}'))).toBe(false)
    const calls = mcpCalls(yield* run.sessions.messages({ sessionID: run.session.id }))
    expect(calls.at(-1)).toMatchObject({
      state: { status: "error", error: expect.stringContaining("specified a rule which prevents you") },
    })
  }),
  60_000,
)

it.instance(
  "returns images, server errors and argument mistakes to the agent",
  Effect.gen(function* () {
    const run = yield* setup({ permission: allow, mcp: { fixture: server({ on_demand: true }) } })
    yield* run.llm.push(
      reply().tool("mcp", { action: "connect", name: "fixture" }),
      reply().tool("mcp", { action: "call", name: "fixture", tool: "image", arguments: {} }),
      reply().tool("mcp", { action: "call", name: "fixture", tool: "fail", arguments: {} }),
      reply().tool("mcp", { action: "call", name: "fixture", tool: "echo", arguments: '{"value":"text"}' }),
      reply().tool("mcp", { action: "call", name: "fixture", tool: "missing", arguments: {} }),
      reply().text("done").stop(),
    )
    yield* run.prompt.prompt({ sessionID: run.session.id, parts: [{ type: "text", text: "try the tools" }] })
    const calls = mcpCalls(yield* run.sessions.messages({ sessionID: run.session.id }))
    expect(calls).toHaveLength(5)
    expect(calls[1]).toMatchObject({
      state: { status: "completed", title: "image", attachments: [{ type: "file", mime: "image/png" }] },
    })
    expect(calls[2]).toMatchObject({ state: { status: "error", error: expect.stringContaining("fixture failure") } })
    expect(calls[3]).toMatchObject({ state: { status: "completed", output: '{"value":"text"}' } })
    expect(calls[4]).toMatchObject({
      state: { status: "error", error: expect.stringContaining('"action": "connect"') },
    })
  }),
  60_000,
)
