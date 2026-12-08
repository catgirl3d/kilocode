import path from "path"
import { expect } from "bun:test"
import { Effect, Fiber, Semaphore } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Agent } from "@/agent/agent"
import * as MCP from "@/mcp"
import { BackgroundJob } from "@/background/job"
import { Command } from "@/command"
import type { Config } from "@/config/config"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Permission } from "@/permission"
import { Question } from "@/question"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Session } from "@/session/session"
import { SessionCompaction } from "@/session/compaction"
import { SessionPrompt } from "@/session/prompt"
import { SessionStatus } from "@/session/status"
import { SessionRunState } from "@/session/run-state"
import { MessageID, PartID, type SessionID } from "@/session/schema"
import { MessageV2 } from "@/session/message-v2"
import { SessionDrain } from "@/kilocode/session/drain"
import { Wakeup } from "@/kilocode/wakeup"
import { TestInstance } from "../../fixture/fixture"
import { pollWithTimeout, testEffect } from "../../lib/effect"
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
      SessionCompaction.node,
      BackgroundJob.node,
      Agent.node,
      MCP.node,
      Command.node,
      EventV2Bridge.node,
      Permission.node,
      Question.node,
      FSUtil.node,
      Wakeup.node,
      RuntimeFlags.node,
      LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
    ]),
    [[RuntimeFlags.node, RuntimeFlags.layer({ enableQuestionTool: true })]],
  ),
)

const lock = Semaphore.makeUnsafe(1)

const editor = (openTabs: string[], activeFile?: string) => ({
  shell: "/bin/fish",
  openTabs,
  ...(activeFile ? { activeFile } : {}),
})

const setup = Effect.fnUntraced(function* (cfg: Partial<Config.Info> = {}) {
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
      ...cfg,
      provider: {
        test: {
          name: "Test",
          npm: "@ai-sdk/openai-compatible",
          options: { apiKey: "test-key", baseURL: llm.url },
          models: { "test-model": model, "selected-model": model },
        },
      },
    }),
  )
  yield* fs.writeWithDirs(path.join(instance.directory, "prompt-prefix-sentinel.txt"), "PROMPT_PREFIX_GUARD_SENTINEL")
  const sessions = yield* Session.Service
  const prompt = yield* SessionPrompt.Service
  const status = yield* SessionStatus.Service
  const permission = yield* Permission.Service
  const question = yield* Question.Service
  const wakeup = yield* Wakeup.Service
  const session = yield* sessions.create({
    title: "Prompt prefix invariant",
    permission: [
      { permission: "*", pattern: "*", action: "allow" },
      { permission: "external_directory", pattern: "*", action: "allow" },
      { permission: "external_directory", pattern: path.join(instance.directory, "*"), action: "allow" },
      { permission: "glob", pattern: "*", action: "allow" },
      { permission: "read", pattern: "*", action: "allow" },
    ],
  })
  yield* permission.allowEverything({ enable: true, sessionID: session.id })
  return { llm, sessions, prompt, status, question, wakeup, instance, session }
})

const messages = (body: Record<string, unknown>) => {
  if (!Array.isArray(body.messages)) throw new Error("Expected model messages")
  return body.messages
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const text = (value: unknown) => {
  if (typeof value === "string") return value
  if (!Array.isArray(value)) return ""
  return value
    .map((part) => {
      const item = record(part) ? part : undefined
      return typeof item?.text === "string" ? item.text : ""
    })
    .join("\n")
}

const system = (body: Record<string, unknown>) =>
  messages(body)
    .filter((message) => record(message) && message.role === "system")
    .map((message) => text(message.content))
    .join("\n")

const head = (body: Record<string, unknown>) => messages(body).at(0)

const appendOnly = (requests: Record<string, unknown>[]) => {
  if (requests.length < 2) throw new Error("Expected at least two model requests")
  for (const [index, next] of requests.slice(1).entries()) {
    const prev = requests[index]
    expect(next.tools).toEqual(prev.tools)
    const previous = prev.messages
    const following = next.messages
    if (!Array.isArray(previous) || !Array.isArray(following)) throw new Error("Expected model message arrays")
    expect(following.slice(0, previous.length)).toEqual(previous)
  }
}

const check = (requests: Record<string, unknown>[]) => {
  if (requests.length < 2) throw new Error(`Expected multiple model requests, got ${requests.length}`)
  for (const request of requests) expect(system(request)).toContain("Default shell: /bin/fish")
  appendOnly(requests)
}

const user = Effect.fnUntraced(function* (input: {
  sessions: Session.Interface
  sessionID: SessionID
  model: MessageV2.User["model"]
  text: string
  editorContext?: MessageV2.User["editorContext"]
}) {
  const message = yield* input.sessions.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID: input.sessionID,
    agent: "code",
    model: input.model,
    time: { created: Date.now() },
    tools: {},
    ...(input.editorContext ? { editorContext: input.editorContext } : {}),
  })
  yield* input.sessions.updatePart({
    id: PartID.ascending(),
    messageID: message.id,
    sessionID: input.sessionID,
    type: "text",
    text: input.text,
  } satisfies MessageV2.TextPart)
  return message
})

const parentRequests = (requests: Record<string, unknown>[]) =>
  requests.filter((request) => request.model === "test-model")

const contains = (requests: Record<string, unknown>[], value: string) =>
  requests.some((request) => JSON.stringify(request).includes(value))

it.instance(
  "tool steps and a follow-up turn with different editor tabs",
  lock.withPermit(
    Effect.gen(function* () {
      const run = yield* setup()
      yield* run.llm.push(reply().tool("read", { filePath: "prompt-prefix-sentinel.txt" }), reply().text("done").stop())
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        editorContext: editor(["a.ts"]),
        parts: [{ type: "text", text: "Find the JSON files." }],
      })
      yield* run.llm.push(reply().text("again").stop())
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        editorContext: editor(["a.ts", "b.ts"], "b.ts"),
        parts: [{ type: "text", text: "Reply with again." }],
      })
      const requests = (yield* run.llm.hits).map((hit) => hit.body)
      expect(contains(requests, "PROMPT_PREFIX_GUARD_SENTINEL")).toBe(true)
      check(requests)
    }),
  ),
  30_000,
)

it.instance(
  "background task completion notice",
  lock.withPermit(
    Effect.gen(function* () {
      const run = yield* setup({ agent: { general: { model: "test/selected-model" } } })
      yield* run.llm.pushMatch(({ body }) => body.model === "selected-model", reply().text("done").stop())
      yield* run.llm.pushMatch(
        ({ body }) => body.model === "test-model",
        reply().tool("task", {
          description: "bench",
          prompt: "Reply done.",
          subagent_type: "general",
          background: true,
        }),
        reply().text("Waiting for the child").stop(),
        reply().text("Child result received").stop(),
        reply().text("ok").stop(),
      )
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        editorContext: editor(["a.ts"]),
        parts: [{ type: "text", text: "Start the background child." }],
      })
      yield* run.llm.wait(4)
      yield* pollWithTimeout(
        run.status.get(run.session.id).pipe(Effect.map((value) => (value.type === "idle" ? true : undefined))),
        "background parent did not become idle after the completion notice",
        "10 seconds",
      )
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        editorContext: editor(["a.ts", "b.ts"], "b.ts"),
        parts: [{ type: "text", text: "Return after the child." }],
      })
      const requests = parentRequests((yield* run.llm.hits).map((hit) => hit.body))
      expect(requests.length).toBe(4)
      expect((yield* run.llm.hits).some((hit) => hit.body.model === "selected-model")).toBe(true)
      expect(contains(requests, "Background task completed")).toBe(true)
      check(requests)
    }),
  ),
  30_000,
)

it.instance(
  "question answered by the user",
  lock.withPermit(
    Effect.gen(function* () {
      const run = yield* setup()
      yield* run.llm.push(
        reply().tool("question", {
          questions: [
            {
              header: "Continue?",
              question: "Should I continue?",
              options: [{ label: "Yes", description: "Continue" }],
            },
          ],
        }),
        reply().text("noted").stop(),
        reply().text("ok").stop(),
      )
      const active = yield* run.prompt
        .prompt({
          sessionID: run.session.id,
          editorContext: editor(["a.ts"]),
          parts: [{ type: "text", text: "Ask me before continuing." }],
        })
        .pipe(Effect.forkScoped)
      const request = yield* pollWithTimeout(
        run.question.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === run.session.id))),
        "question did not become pending",
        "10 seconds",
      )
      if (!request) throw new Error("Expected a pending question")
      yield* run.question.reply({ requestID: request.id, answers: [["Yes"]] })
      yield* Fiber.join(active)
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        editorContext: editor(["a.ts", "b.ts"], "b.ts"),
        parts: [{ type: "text", text: "Continue after the answer." }],
      })
      const requests = (yield* run.llm.hits).map((hit) => hit.body)
      expect(contains(requests, "Should I continue?")).toBe(true)
      expect(contains(requests, "Yes")).toBe(true)
      check(requests)
    }),
  ),
  30_000,
)

it.instance(
  "scheduled wakeup resume",
  lock.withPermit(
    Effect.gen(function* () {
      const run = yield* setup()
      yield* run.llm.push(
        reply().tool("schedule_wakeup", { prompt: "check again", delay: "10s", reason: "bench" }),
        reply().text("scheduled").stop(),
        reply().text("resumed").stop(),
      )
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        editorContext: editor(["a.ts"]),
        parts: [{ type: "text", text: "Schedule the next check." }],
      })
      const info = (yield* run.wakeup.list({ sessionID: run.session.id })).at(0)
      if (!info) throw new Error("Expected a scheduled wakeup")
      yield* run.wakeup.cancel(info.id, run.session.id)
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        agent: "code",
        parts: [
          {
            type: "text",
            text: Wakeup.text(info),
            synthetic: true,
            metadata: { background: true, wakeup: true, wakeupID: info.id },
          },
        ],
      })
      const requests = (yield* run.llm.hits).map((hit) => hit.body)
      expect(contains(requests, "[scheduled wakeup] check again")).toBe(true)
      expect(contains(requests, info.id)).toBe(true)
      check(requests)
    }),
  ),
  30_000,
)

it.instance(
  "stored user message without editor context",
  lock.withPermit(
    Effect.gen(function* () {
      const run = yield* setup()
      yield* run.llm.push(reply().text("first").stop(), reply().text("stored").stop())
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        editorContext: editor(["a.ts"]),
        parts: [{ type: "text", text: "First turn." }],
      })
      const prior = (yield* run.sessions.messages({ sessionID: run.session.id })).findLast(
        (message) => message.info.role === "user",
      )
      if (!prior || prior.info.role !== "user") throw new Error("Expected a prior user message")
      yield* user({
        sessions: run.sessions,
        sessionID: run.session.id,
        model: prior.info.model,
        text: "Stored follow-up.",
      })
      yield* run.prompt.loop({ sessionID: run.session.id })
      const requests = (yield* run.llm.hits).map((hit) => hit.body)
      expect(contains(requests, "Stored follow-up.")).toBe(true)
      check(requests)
    }),
  ),
  30_000,
)

it.instance(
  "foreground subagent",
  lock.withPermit(
    Effect.gen(function* () {
      const run = yield* setup({ agent: { general: { model: "test/selected-model" } } })
      yield* run.llm.pushMatch(({ body }) => body.model === "selected-model", reply().text("child").stop())
      yield* run.llm.pushMatch(
        ({ body }) => body.model === "test-model",
        reply().tool("task", {
          description: "foreground",
          prompt: "Reply with child.",
          subagent_type: "general",
        }),
        reply().text("parent").stop(),
        reply().text("follow-up").stop(),
      )
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        editorContext: editor(["a.ts"]),
        parts: [{ type: "text", text: "Run the foreground child." }],
      })
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        editorContext: editor(["a.ts", "b.ts"], "b.ts"),
        parts: [{ type: "text", text: "Continue after the child." }],
      })
      const requests = parentRequests((yield* run.llm.hits).map((hit) => hit.body))
      expect(requests.length).toBe(3)
      expect((yield* run.llm.hits).some((hit) => hit.body.model === "selected-model")).toBe(true)
      expect(contains(requests, "<task")).toBe(true)
      expect(contains(requests, "child")).toBe(true)
      check(requests)
    }),
  ),
  30_000,
)

it.instance(
  "auto compaction keeps the system prompt and tools",
  lock.withPermit(
    Effect.gen(function* () {
      const run = yield* setup({
        compaction: {
          auto: true,
          threshold_percent: 70,
          tail_turns: 0,
          preserve_recent_tokens: 0,
        },
      })
      yield* run.llm.push(
        reply().text("first").stop(),
        reply().text("summary").stop(),
        reply().tool("read", { filePath: "opencode.json" }),
        reply().text("final").stop(),
      )
      yield* run.prompt.prompt({
        sessionID: run.session.id,
        editorContext: editor(["a.ts"]),
        parts: [{ type: "text", text: "Create the initial history." }],
      })
      const prior = (yield* run.sessions.messages({ sessionID: run.session.id })).findLast(
        (message) => message.info.role === "assistant",
      )
      if (!prior || prior.info.role !== "assistant") throw new Error("Expected a prior assistant message")
      yield* run.sessions.updateMessage({
        ...prior.info,
        tokens: { input: 95_000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      const last = (yield* run.sessions.messages({ sessionID: run.session.id })).findLast(
        (message) => message.info.role === "user",
      )
      if (!last || last.info.role !== "user") throw new Error("Expected a prior user message")
      yield* user({
        sessions: run.sessions,
        sessionID: run.session.id,
        model: last.info.model,
        text: "Continue after compaction.",
        editorContext: editor(["a.ts", "b.ts"], "b.ts"),
      })
      yield* run.prompt.loop({ sessionID: run.session.id })
      const requests = (yield* run.llm.hits).map((hit) => hit.body)
      expect(contains(requests, "summary")).toBe(true)
      const marker = requests.findIndex((request) => JSON.stringify(request).includes("Continue after compaction."))
      expect(marker).toBeGreaterThanOrEqual(0)
      const before = requests[0]
      const after = requests.slice(marker)
      expect(after.length).toBeGreaterThanOrEqual(2)
      for (const request of after) {
        expect(head(request)).toEqual(head(before))
        expect(system(request)).toEqual(system(before))
        expect(request.tools).toEqual(before.tools)
      }
      appendOnly(after)
    }),
  ),
  30_000,
)
