import { afterEach, beforeEach, describe, expect } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Cause, Effect } from "effect"
import { DiagnosticSeverity } from "vscode-languageserver-types"
import { Agent } from "../../src/agent/agent"
import { Config } from "@/config/config"
import { EventV2Bridge } from "@/event-v2-bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { LSP } from "@/lsp/lsp"
import { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncate"
import { LspTool } from "../../src/tool/lsp"
import { MessageID, SessionID } from "../../src/session/schema"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { install } from "./fixture/typescript7"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Agent.node,
      FSUtil.node,
      CrossSpawnSpawner.node,
      Truncate.node,
      LSP.node,
      Config.node,
      RuntimeFlags.node,
      EventV2Bridge.node,
    ]),
    [[RuntimeFlags.node, RuntimeFlags.layer({ experimentalLspTool: true })]],
  ),
)

const options = {
  config: {
    lsp: {
      deno: { disabled: true },
      eslint: { disabled: true },
      biome: { disabled: true },
      oxlint: { disabled: true },
    },
  },
} as const

const ctx: Tool.Context = {
  sessionID: SessionID.make("ses_test"),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const init = Effect.fn("LspTypescriptNativeTest.init")(function* () {
  const info = yield* LspTool
  return yield* info.init()
})

const run = Effect.fn("LspTypescriptNativeTest.run")(function* (args: Tool.InferParameters<typeof LspTool>) {
  const tool = yield* init()
  return yield* tool.execute(args, ctx)
})

async function seed(dir: string) {
  await fs.writeFile(path.join(dir, "tsconfig.json"), `{"compilerOptions":{"strict":true}}`)
  await fs.writeFile(path.join(dir, "a.ts"), 'export function greet(name: string) { return name }\ngreet("x")\n')
}

let experimental = false

beforeEach(() => {
  experimental = Flag.KILO_EXPERIMENTAL_LSP_TOOL
  Flag.KILO_EXPERIMENTAL_LSP_TOOL = true
})

afterEach(async () => {
  await disposeAllInstances()
  Flag.KILO_EXPERIMENTAL_LSP_TOOL = experimental
})

describe("TypeScript code navigation through the lsp tool", () => {
  it.instance(
    "answers TypeScript navigation through the project's TypeScript 7",
    () =>
      Effect.gen(function* () {
        const dir = (yield* TestInstance).directory
        yield* Effect.promise(() => seed(dir))
        yield* Effect.promise(() => install(dir))
        const out = yield* run({ operation: "goToDefinition", filePath: path.join(dir, "a.ts"), line: 2, character: 2 })
        const locations = out.metadata.result as Array<{ uri: string; range: { start: { line: number } } }>
        expect(locations).toHaveLength(1)
        expect(locations.at(0)?.range.start.line).toBe(0)
        expect(locations.at(0)?.uri.endsWith("/a.ts")).toBe(true)
      }),
    options,
  )

  it.instance(
    "reports TypeScript errors through the native server",
    () =>
      Effect.gen(function* () {
        const dir = (yield* TestInstance).directory
        yield* Effect.promise(() => seed(dir))
        yield* Effect.promise(() => install(dir))
        const file = path.join(dir, "broken.ts")
        yield* Effect.promise(() => fs.writeFile(file, "export const value: string = 1\n"))
        const lsp = yield* LSP.Service
        yield* lsp.touchFile(file, "document")
        const diagnostics = yield* lsp.diagnostics()
        const entry = Object.entries(diagnostics).find(([key]) => path.basename(key) === "broken.ts")?.[1] ?? []
        const errors = entry.filter((item) => item.severity === DiagnosticSeverity.Error)
        expect(errors).toHaveLength(1)
        expect(errors.at(0)?.message).toContain("not assignable")
      }),
    options,
  )

  it.instance(
    "says that navigation is unavailable without TypeScript 7",
    () =>
      Effect.gen(function* () {
        const dir = (yield* TestInstance).directory
        yield* Effect.promise(() => seed(dir))
        const filePath = path.join(dir, "a.ts")
        const calls = [
          { operation: "goToDefinition", filePath, line: 2, character: 2 },
          { operation: "findReferences", filePath, line: 2, character: 2 },
          { operation: "hover", filePath, line: 2, character: 2 },
          { operation: "documentSymbol", filePath, line: 2, character: 2 },
          { operation: "workspaceSymbol", filePath, line: 2, character: 2, query: "" },
        ] as const
        for (const args of calls) {
          const exit = yield* Effect.exit(run(args))
          expect(exit._tag).toBe("Failure")
          if (exit._tag !== "Failure") continue
          expect(Cause.pretty(exit.cause)).toContain("TypeScript code navigation is unavailable")
        }
      }),
    options,
  )

  it.instance(
    "keeps type checks when the native server is missing",
    () =>
      Effect.gen(function* () {
        const dir = (yield* TestInstance).directory
        yield* Effect.promise(() => seed(dir))
        const file = path.join(dir, "a.ts")
        const lsp = yield* LSP.Service
        yield* lsp.touchFile(file)
        const status = yield* lsp.status()
        expect(status.filter((item) => item.id === "typescript")).toHaveLength(1)
        expect(yield* lsp.hasClients(file)).toBe(true)
      }),
    options,
  )
})
