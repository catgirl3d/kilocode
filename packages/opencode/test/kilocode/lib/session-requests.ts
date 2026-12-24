import path from "path"
import { expect } from "bun:test"
import { Effect } from "effect"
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
import { testEffect } from "../../lib/effect"
import { TestLLMServer } from "../../lib/llm-server"

/** Runs the real session loop against a scripted model server, so a test can read the requests it sends. */
export const it = testEffect(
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

/** Config of an MCP server with a few tools, a resource and instructions. */
export const server = (extra: Record<string, unknown> = {}) => ({
  type: "local",
  command: [process.execPath, fixture],
  ...extra,
})

export const setup = Effect.fnUntraced(function* (
  extra: Record<string, unknown> = {},
  override: Record<string, unknown> = {},
) {
  const llm = yield* TestLLMServer
  const fs = yield* FSUtil.Service
  const instance = yield* TestInstance
  const model = {
    name: "Test Model",
    tool_call: true,
    attachment: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    limit: { context: 100000, output: 10000 },
    ...override,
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
  const session = yield* sessions.create({ title: "Request prefix" })
  const permission = yield* Permission.Service
  const mcp = yield* MCP.Service
  return { llm, sessions, prompt, instance, session, permission, mcp }
})

export const bodies = (hits: { body: Record<string, unknown> }[]) => hits.map((hit) => hit.body)

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const list = (body: Record<string, unknown>) => {
  const items = body.messages
  if (!Array.isArray(items)) throw new Error("Expected model messages")
  return items.filter(record)
}

export const system = (body: Record<string, unknown>) => {
  const first = list(body).at(0)
  if (!first) throw new Error("Expected a system message")
  return first
}

export const last = (body: Record<string, unknown>) => {
  const item = list(body).at(-1)
  if (!item) throw new Error("Expected a model message")
  return item
}

export const text = (input: Record<string, unknown>) => {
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

export const names = (body: Record<string, unknown>) => {
  const tools = body.tools
  if (!Array.isArray(tools)) throw new Error("Expected model tools")
  return tools.flatMap((tool) => (record(tool) && record(tool.function) ? [String(tool.function.name)] : []))
}

export const description = (body: Record<string, unknown>, name: string) => {
  const tools = body.tools
  if (!Array.isArray(tools)) throw new Error("Expected model tools")
  const tool = tools.find((item) => record(item) && record(item.function) && item.function.name === name)
  if (!record(tool) || !record(tool.function)) throw new Error(`Expected tool ${name}`)
  return String(tool.function.description)
}

export const grows = (requests: Record<string, unknown>[]) => {
  for (const [index, body] of requests.slice(1).entries()) {
    const previous = list(requests[index])
    expect(list(body).slice(0, previous.length)).toEqual(previous)
  }
}
