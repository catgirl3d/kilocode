import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { MemoryService } from "@kilocode/kilo-memory/effect/service"
import { BackgroundJob } from "../../../src/background/job"
import { LSP } from "../../../src/lsp/lsp"
import { MCP } from "../../../src/mcp"
import { Plugin } from "../../../src/plugin"
import { Session } from "../../../src/session/session"
import { SessionPrompt } from "../../../src/session/prompt"
import { SessionSummary } from "../../../src/session/summary"
import { KiloSessions } from "../../../src/kilo-sessions/kilo-sessions"
import { provideTmpdirServer } from "../../fixture/fixture"
import { awaitWithTimeout, testEffect } from "../../lib/effect"
import { TestLLMServer } from "../../lib/llm-server"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"

// The real prompt loop, task tool and session store run here. Only the model
// endpoint is a scripted server, and services the task path never reaches
// (summaries, plugins, LSP, MCP) are the shared inert test doubles.
const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const plugin = Layer.mock(Plugin.Service)({
  trigger: <Output>(_name: string, _input: unknown, output: Output) => Effect.succeed(output),
  list: () => Effect.succeed([]),
  init: () => Effect.void,
})

const mcp = Layer.succeed(
  MCP.Service,
  MCP.Service.of({
    status: () => Effect.succeed({}),
    tools: () => Effect.succeed({}),
    prompts: () => Effect.succeed({}),
    resources: () => Effect.succeed({}),
    instructions: () => Effect.succeed([]),
    resourceTemplates: () => Effect.succeed({}),
    clients: () => Effect.succeed({}),
    add: () => Effect.succeed({ status: { status: "disabled" as const } }),
    connect: () => Effect.void,
    disconnect: () => Effect.void,
    remove: () => Effect.void,
    getPrompt: () => Effect.succeed(undefined),
    readResource: () => Effect.succeed(undefined),
    startAuth: () => Effect.die("unexpected MCP auth in subagent model test"),
    authenticate: () => Effect.die("unexpected MCP auth in subagent model test"),
    finishAuth: () => Effect.die("unexpected MCP auth in subagent model test"),
    removeAuth: () => Effect.void,
    cancelAuth: () => Effect.void,
    supportsOAuth: () => Effect.succeed(false),
    hasStoredTokens: () => Effect.succeed(false),
    getAuthStatus: () => Effect.succeed("not_authenticated" as const),
  }),
)

const lsp = Layer.succeed(
  LSP.Service,
  LSP.Service.of({
    init: () => Effect.void,
    status: () => Effect.succeed([]),
    hasClients: () => Effect.succeed(false),
    touchFile: () => Effect.void,
    diagnostics: () => Effect.succeed({}),
    hover: () => Effect.succeed(undefined),
    definition: () => Effect.succeed([]),
    references: () => Effect.succeed([]),
    implementation: () => Effect.succeed([]),
    documentSymbol: () => Effect.succeed([]),
    workspaceSymbol: () => Effect.succeed([]),
    prepareCallHierarchy: () => Effect.succeed([]),
    incomingCalls: () => Effect.succeed([]),
    outgoingCalls: () => Effect.succeed([]),
  }),
)

const memory = LayerNode.make({ service: MemoryService.Service, layer: MemoryService.layer, deps: [] })
const server = LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] })
const root = LayerNode.group([
  SessionPrompt.node,
  Session.node,
  SessionProjector.node,
  BackgroundJob.node,
  Database.node,
  CrossSpawnSpawner.node,
  memory,
  server,
])

const it = testEffect(
  LayerNode.compile(root, [
    [SessionSummary.node, summary],
    [Plugin.node, plugin],
    [LSP.node, lsp],
    [MCP.node, mcp],
    [KiloSessions.node, KiloSessions.testLayer],
  ]),
)

const model = (id: string) => ({
  id,
  name: id,
  attachment: false,
  reasoning: false,
  temperature: false,
  tool_call: true,
  release_date: "2025-01-01",
  limit: { context: 100000, output: 10000 },
  cost: { input: 0, output: 0 },
  options: {},
})

// The chat runs on main-model; Settings name settings-model; the chat may choose chosen-model.
const config = (url: string) => ({
  model: "test/main-model",
  subagent_model: "test/settings-model",
  enabled_providers: ["test"],
  snapshot: false,
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "main-model": model("main-model"),
        "settings-model": model("settings-model"),
        "chosen-model": model("chosen-model"),
        "agent-model": model("agent-model"),
      },
      options: { apiKey: "test-key", baseURL: url },
    },
  },
})

const ref = (id: string) => ({ providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make(id) })
const chosen = ref("chosen-model")
const stored = { providerID: "test", modelID: "chosen-model" }
const on = (id: string) => (hit: { body: Record<string, unknown> }) => hit.body.model === id
const task = (subagent: string) => ({ description: "Check", prompt: "Check the scope.", subagent_type: subagent })

const delegate = Effect.fnUntraced(function* (input: {
  llm: TestLLMServer["Service"]
  subagent?: SessionPrompt.PromptInput["subagent"]
  agent?: string
  child: string
  session?: Session.Info
}) {
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  // Every reply is bound to the model that must ask for it, so a child on the
  // wrong model gets no scripted answer and the assertions below name it.
  yield* input.llm.toolMatch(on("main-model"), "task", task(input.agent ?? "general"))
  yield* input.llm.textMatch(on(input.child), "Child finished.")
  yield* input.llm.textMatch(on("main-model"), "Parent finished.")
  const chat = input.session ?? (yield* sessions.create({ title: "Subagent model" }))
  yield* awaitWithTimeout(
    prompt.prompt({
      sessionID: chat.id,
      agent: "code",
      parts: [{ type: "text", text: "Delegate the check." }],
      ...(input.subagent !== undefined ? { subagent: input.subagent } : {}),
    }),
    "delegation did not finish",
    "20 seconds",
  )
  const children = yield* sessions.children(chat.id)
  const child = children.at(-1)
  if (!child) throw new Error("no child session was created")
  const replies = (yield* sessions.messages({ sessionID: child.id })).flatMap((item) =>
    item.info.role === "assistant" ? [`${item.info.providerID}/${item.info.modelID}`] : [],
  )
  return { chat, child, replies }
})

it.live("a task runs on the subagent model the chat chose", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const sessions = yield* Session.Service
      const result = yield* delegate({ llm, subagent: chosen, child: "chosen-model" })
      expect(result.replies).toEqual(["test/chosen-model"])
      expect((yield* sessions.get(result.chat.id)).metadata?.["kilo.subagent"]).toEqual(stored)
    }),
    { config },
  ),
)

it.live("a chat without a choice runs its task on the Settings subagent model", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const result = yield* delegate({ llm, child: "settings-model" })
      expect(result.replies).toEqual(["test/settings-model"])
    }),
    { config },
  ),
)

it.live("null returns a chat that chose a model to the Settings subagent model", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Reset" })
      yield* prompt.prompt({
        sessionID: chat.id,
        noReply: true,
        parts: [{ type: "text", text: "Remember the choice." }],
        subagent: chosen,
      })
      expect((yield* sessions.get(chat.id)).metadata?.["kilo.subagent"]).toEqual(stored)
      const result = yield* delegate({ llm, subagent: null, child: "settings-model", session: chat })
      expect(result.replies).toEqual(["test/settings-model"])
      expect((yield* sessions.get(chat.id)).metadata?.["kilo.subagent"]).toBeUndefined()
    }),
    { config },
  ),
)

it.live("a chosen model that is not available falls back to the Settings subagent model", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const result = yield* delegate({
        llm,
        subagent: ref("gone-model"),
        child: "settings-model",
      })
      expect(result.replies).toEqual(["test/settings-model"])
    }),
    { config },
  ),
)

it.live("a chosen model whose provider is gone falls back to the Settings subagent model", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const result = yield* delegate({
        llm,
        subagent: { providerID: ProviderV2.ID.make("gone"), modelID: ModelV2.ID.make("any-model") },
        child: "settings-model",
      })
      expect(result.replies).toEqual(["test/settings-model"])
    }),
    { config },
  ),
)

it.live("an agent's own model wins over the chat's choice", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const result = yield* delegate({ llm, subagent: chosen, agent: "reviewer", child: "agent-model" })
      expect(result.replies).toEqual(["test/agent-model"])
    }),
    {
      config: (url) => ({
        ...config(url),
        agent: { reviewer: { mode: "subagent" as const, model: "test/agent-model", description: "Reviews code." } },
      }),
    },
  ),
)

it.live("a nested task inherits the root chat's choice", () =>
  provideTmpdirServer(
    Effect.fnUntraced(function* ({ llm }) {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      // root (main) -> planner (chosen) -> general (chosen, found by walking up to the root)
      yield* llm.toolMatch(on("main-model"), "task", task("planner"))
      yield* llm.toolMatch(on("chosen-model"), "task", task("general"))
      yield* llm.textMatch(on("chosen-model"), "Grandchild finished.")
      yield* llm.textMatch(on("chosen-model"), "Planner finished.")
      yield* llm.textMatch(on("main-model"), "Root finished.")
      const chat = yield* sessions.create({ title: "Nested" })
      yield* awaitWithTimeout(
        prompt.prompt({
          sessionID: chat.id,
          agent: "code",
          parts: [{ type: "text", text: "Plan, then delegate." }],
          subagent: chosen,
        }),
        "nested delegation did not finish",
        "30 seconds",
      )
      const planner = (yield* sessions.children(chat.id)).at(-1)
      if (!planner) throw new Error("no planner session")
      const grandchild = (yield* sessions.children(planner.id)).at(-1)
      if (!grandchild) throw new Error("no nested session")
      expect(grandchild.metadata?.["kilo.subagent"]).toBeUndefined()
      const replies = (yield* sessions.messages({ sessionID: grandchild.id })).flatMap((item) =>
        item.info.role === "assistant" ? [`${item.info.providerID}/${item.info.modelID}`] : [],
      )
      expect(replies).toEqual(["test/chosen-model"])
    }),
    {
      config: (url) => ({
        ...config(url),
        subagent_depth: 2,
        agent: {
          planner: { mode: "subagent" as const, description: "Plans work.", permission: { task: "allow" as const } },
        },
      }),
    },
  ),
)
