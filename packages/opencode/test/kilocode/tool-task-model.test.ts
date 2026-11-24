import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { afterEach, beforeAll, describe, expect } from "bun:test"
import { Cause, Deferred, Effect, Exit, Schema } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import fs from "fs/promises"
import path from "path"
import { Agent } from "../../src/agent/agent"
import { BackgroundJob } from "../../src/background/job"
import { Bus } from "../../src/bus"
import { SessionRunState } from "../../src/session/run-state"
import { SessionStatus } from "../../src/session/status"
import { SessionDrain } from "@/kilocode/session/drain"
import { KiloTask } from "@/kilocode/tool/task"
import { KiloSubagentChoice } from "@/kilocode/session/subagent-choice"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Config } from "../../src/config/config"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import * as CrossSpawnSpawner from "@opencode-ai/core/cross-spawn-spawner"
import { Global } from "@opencode-ai/core/global"
import { Instance } from "../../src/kilocode/instance"
import { Session } from "../../src/session/session"
import { MessageV2 } from "../../src/session/message-v2"
import type { SessionPrompt } from "../../src/session/prompt"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { Provider } from "../../src/provider/provider"
import { TaskTool, type TaskPromptOps } from "../../src/tool/task"
import { Truncate } from "../../src/tool/truncate"
import { ToolRegistry } from "../../src/tool/registry"
import { disposeAllInstances, provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const state = path.join(Global.Path.state, "model.json")

afterEach(async () => {
  process.env.KILO_CLIENT = "cli"
  await fs.rm(state, { force: true }).catch(() => undefined)
  await disposeAllInstances()
})

beforeAll(async () => {
  process.env.KILO_CLIENT = "cli"
  await fs.rm(state, { force: true }).catch(() => undefined)
})

const parent = {
  providerID: ProviderV2.ID.make("parent-provider"),
  modelID: ModelV2.ID.make("parent-model"),
}

const saved = {
  providerID: ProviderV2.ID.make("saved-provider"),
  modelID: ModelV2.ID.make("saved-model"),
}

const cfg = {
  providerID: ProviderV2.ID.make("config-provider"),
  modelID: ModelV2.ID.make("config-model"),
}

const inherited = "thorough"
const overrideVariant = "full"
const savedVariant = "fast"
const cfgVariant = "balanced"
const sub = {
  providerID: ProviderV2.ID.make("sub-provider"),
  modelID: ModelV2.ID.make("sub-model"),
}
const subVariant = "deep"

function custom(id: string, model: string, variants: string[] = [], name = model) {
  return {
    name: id,
    id,
    env: [],
    npm: "@ai-sdk/openai-compatible",
    models: {
      [model]: {
        id: model,
        name,
        attachment: false,
        reasoning: variants.length > 0,
        temperature: false,
        tool_call: true,
        release_date: "2025-01-01",
        limit: { context: 100_000, output: 10_000 },
        cost: { input: 0, output: 0 },
        options: {},
        variants: Object.fromEntries(variants.map((variant) => [variant, {}])),
      },
    },
    options: { apiKey: "test-key", baseURL: "http://localhost:1/v1" },
  }
}

const parentProvider = custom("parent-provider", "parent-model", [inherited, overrideVariant])
const configProvider = custom("config-provider", "config-model", [cfgVariant, overrideVariant])
const savedProvider = custom("saved-provider", "saved-model", [savedVariant, overrideVariant])
const subProvider = custom("sub-provider", "sub-model", [subVariant, overrideVariant])
const catalog = {
  provider: {
    "parent-provider": {
      ...parentProvider,
      models: { ...parentProvider.models, ...custom("parent-provider", "shared-model").models },
    },
    "saved-provider": {
      ...savedProvider,
      models: {
        ...savedProvider.models,
        ...custom("saved-provider", "dup-model").models,
        ...custom("saved-provider", "shared-model").models,
      },
    },
    "config-provider": {
      ...configProvider,
      models: {
        ...configProvider.models,
        ...custom("config-provider", "dup-model").models,
        ...custom("config-provider", "codestral-latest", [], "Codestral (latest)").models,
        ...custom("config-provider", "org/model", [], "Org/Model").models,
        ...custom("config-provider", "slash-name-model", [], "Vendor / Model").models,
      },
    },
    "sub-provider": subProvider,
  },
}

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Agent.node,
      BackgroundJob.node,
      Bus.node,
      Config.node,
      RuntimeFlags.node,
      SessionRunState.node,
      SessionStatus.node,
      SessionDrain.node,
      EventV2Bridge.node,
      CrossSpawnSpawner.node,
      Session.node,
      SessionProjector.node,
      Truncate.node,
      Provider.node,
      ToolRegistry.node,
      Database.node,
    ]),
  ),
)

const seed = Effect.fn("TaskToolModelTest.seed")(function* (title = "Parent", variant?: string) {
  const session = yield* Session.Service
  const chat = yield* session.create({ title })
  const user = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID: chat.id,
    agent: "build",
    model: parent,
    time: { created: Date.now() },
  })
  const assistant: MessageV2.Assistant = {
    id: MessageID.ascending(),
    role: "assistant",
    parentID: user.id,
    sessionID: chat.id,
    mode: "build",
    agent: "build",
    cost: 0,
    path: { cwd: "/tmp", root: "/tmp" },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: parent.modelID,
    providerID: parent.providerID,
    variant,
    time: { created: Date.now() },
  }
  yield* session.updateMessage(assistant)
  return { chat, assistant }
})

function stubOps(opts?: { onPrompt?: (input: SessionPrompt.PromptInput) => void; text?: string }): TaskPromptOps {
  const prompt = (input: SessionPrompt.PromptInput) =>
    Effect.sync(() => {
      opts?.onPrompt?.(input)
      return reply(input, opts?.text ?? "done")
    })
  return {
    cancel: () => Effect.void,
    resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
    prompt,
  }
}

function reply(input: SessionPrompt.PromptInput, text: string): MessageV2.WithParts {
  const id = MessageID.ascending()
  return {
    info: {
      id,
      role: "assistant",
      parentID: input.messageID ?? MessageID.ascending(),
      sessionID: input.sessionID,
      mode: input.agent ?? "general",
      agent: input.agent ?? "general",
      cost: 0,
      path: { cwd: "/tmp", root: "/tmp" },
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: input.model?.modelID ?? parent.modelID,
      providerID: input.model?.providerID ?? parent.providerID,
      time: { created: Date.now() },
      finish: "stop",
    },
    parts: [
      {
        id: PartID.ascending(),
        messageID: id,
        sessionID: input.sessionID,
        type: "text",
        text,
      },
    ],
  }
}

function writeState(input: unknown) {
  return Effect.promise(async () => {
    await fs.mkdir(Global.Path.state, { recursive: true })
    await fs.writeFile(state, JSON.stringify(input))
  })
}

function run(input: {
  agent: "pinned" | "worker" | "bare"
  state?: unknown
  client?: string
  variant?: string
  enabled?: boolean
  allowed?: string[]
  config?: Pick<Config.Info, "subagent_model" | "subagent_variant" | "subagent_variant_overrides">
  selection?: { model?: string | null; provider?: string | null; variant?: string | null }
  launch?: { model?: string | null; provider?: string | null; variant?: string | null }
  resume?: Session.Info["model"]
  pin?: Parameters<typeof KiloTask.remember>[1]
  choice?: unknown
}) {
  return provideTmpdirInstance(
    () =>
      Effect.gen(function* () {
        process.env.KILO_CLIENT = input.client ?? "cli"
        if (input.state) yield* writeState(input.state)

        const { chat, assistant } = yield* seed(input.agent, input.variant)
        const sessions = yield* Session.Service
        if (input.choice !== undefined) {
          yield* sessions.setMetadata({
            sessionID: chat.id,
            metadata: { ...chat.metadata, [KiloSubagentChoice.KEY]: input.choice },
          })
        }
        const child =
          input.resume || input.pin
            ? yield* sessions.create({
                parentID: chat.id,
                model: input.resume,
                metadata: input.pin && KiloTask.remember(undefined, input.pin),
              })
            : undefined
        const tool = yield* TaskTool
        const def = yield* tool.init()
        let seen: SessionPrompt.PromptInput | undefined
        const promptOps = stubOps({ onPrompt: (value) => (seen = value) })
        const execute = (
          selection: { model?: string | null; provider?: string | null; variant?: string | null } | undefined,
          task?: string,
        ) =>
          def.execute(
            {
              description: `run ${input.agent}`,
              prompt: "inspect resolution",
              subagent_type: input.agent,
              task_id: task,
              ...selection,
            },
            {
              sessionID: chat.id,
              messageID: assistant.id,
              agent: "build",
              abort: new AbortController().signal,
              extra: { promptOps, namedAgentTypes: [input.agent] },
              messages: [],
              metadata: () => Effect.void,
              ask: () => Effect.void,
            },
          )

        // The resume call below must start without the launch call's prompt.
        const launched = input.launch
          ? yield* execute(input.launch).pipe(Effect.tap(() => Effect.sync(() => (seen = undefined))))
          : undefined
        const result = yield* execute(input.selection, launched?.metadata.sessionId ?? child?.id).pipe(
          Effect.onError(() =>
            Effect.gen(function* () {
              expect(seen).toBeUndefined()
              expect(yield* sessions.children(chat.id)).toHaveLength(input.resume || input.launch || input.pin ? 1 : 0)
            }),
          ),
        )

        return {
          prompt: seen?.model,
          variant: seen?.variant,
          model: result.metadata.model,
          metadataVariant: result.metadata.variant,
          metadata: result.metadata,
          pin: KiloTask.pinned((yield* sessions.get(result.metadata.sessionId)).metadata),
        }
      }),
    {
      config: {
        ...catalog,
        ...input.config,
        experimental: { task_model_selection: input.enabled ?? false, task_models: input.allowed },
        agent: {
          worker: { mode: "subagent" },
          pinned: { mode: "subagent", model: "config-provider/config-model", variant: cfgVariant },
          bare: { mode: "subagent", model: "config-model", variant: cfgVariant },
        },
      },
    },
  )
}

describe("tool.task model resolution", () => {
  for (const example of [
    { selection: { model: "sub-provider/sub-model", variant: subVariant }, model: sub, variant: subVariant },
    { selection: { model: "SUB model", provider: "sub-provider" }, model: sub, variant: undefined },
    { selection: { variant: overrideVariant }, model: cfg, variant: overrideVariant },
    { selection: {}, model: cfg, variant: cfgVariant },
    { selection: { model: null, provider: null, variant: null }, model: cfg, variant: cfgVariant },
    { selection: { model: "sub-model", provider: null, variant: null }, model: sub, variant: undefined },
    { selection: { model: null, provider: null, variant: overrideVariant }, model: cfg, variant: overrideVariant },
  ]) {
    it.live(`selects ${JSON.stringify(example.selection)}`, () =>
      run({ agent: "pinned", enabled: true, selection: example.selection, variant: inherited }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(example.model)
            expect(result.variant).toEqual(example.variant)
            expect(result.model).toEqual(example.model)
            expect(result.metadataVariant).toEqual(example.variant)
          }),
        ),
      ),
    )
  }

  for (const example of [
    { enabled: false, selection: { model: "sub-model" }, error: "experimental.task_model_selection=true" },
    { enabled: false, selection: { variant: "full" }, error: "experimental.task_model_selection=true" },
    { enabled: true, selection: { provider: "sub-provider" }, error: "provider requires a model" },
    { enabled: true, selection: { model: "missing" }, error: "model is not available" },
    { enabled: true, selection: { model: "model" }, error: "is ambiguous" },
    { enabled: true, selection: { model: "sub-model", provider: "missing" }, error: "provider is not available" },
    { enabled: true, selection: { model: "sub-model", variant: "missing" }, error: "Available variants:" },
    { enabled: true, selection: { variant: "missing" }, error: "Available variants:" },
    { enabled: true, selection: { model: " " }, error: "must not be empty" },
    { enabled: true, selection: { variant: "__proto__" }, error: "Available variants:" },
  ]) {
    it.live(`rejects ${JSON.stringify(example.selection)}`, () =>
      run({ agent: "worker", enabled: example.enabled, selection: example.selection }).pipe(
        Effect.exit,
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(Exit.isFailure(result)).toBe(true)
            if (Exit.isFailure(result)) expect(Cause.pretty(result.cause)).toContain(example.error)
          }),
        ),
      ),
    )
  }

  for (const enabled of [false, true]) {
    for (const selection of [undefined, { model: null, provider: null, variant: null }]) {
      it.live(
        `inherits parent model and reasoning with selection ${JSON.stringify(selection)} and enabled ${enabled}`,
        () =>
          run({ agent: "worker", enabled, selection, variant: inherited }).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                expect(result.prompt).toEqual(parent)
                expect(result.variant).toEqual(inherited)
                expect(result.model).toEqual(parent)
                expect(result.metadataVariant).toEqual(inherited)
              }),
            ),
          ),
      )

      it.live(`follows settings on resume with selection ${JSON.stringify(selection)} and enabled ${enabled}`, () =>
        run({
          agent: "pinned",
          enabled,
          selection,
          resume: { id: sub.modelID, providerID: sub.providerID, variant: subVariant },
        }).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              expect(result.prompt).toEqual(cfg)
              expect(result.variant).toEqual(cfgVariant)
              expect(result.pin).toBeUndefined()
            }),
          ),
        ),
      )
    }
  }

  it.live("applies a reasoning override to the settings model on resume", () =>
    run({
      agent: "pinned",
      enabled: true,
      resume: { id: sub.modelID, providerID: sub.providerID, variant: subVariant },
      selection: { variant: overrideVariant },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(cfg)
          expect(result.variant).toEqual(overrideVariant)
        }),
      ),
    ),
  )

  it.live("keeps an explicitly chosen model on resume", () =>
    run({
      agent: "pinned",
      enabled: true,
      launch: { model: "sub-provider/sub-model", variant: subVariant },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(sub)
          expect(result.variant).toEqual(subVariant)
          expect(result.pin).toEqual({ model: sub, variant: subVariant })
        }),
      ),
    ),
  )

  it.live("keeps an explicitly chosen reasoning effort on resume", () =>
    run({
      agent: "pinned",
      enabled: true,
      launch: { variant: overrideVariant },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(cfg)
          expect(result.variant).toEqual(overrideVariant)
          expect(result.pin).toEqual({ variant: overrideVariant })
        }),
      ),
    ),
  )

  it.live("replaces an explicit model choice on resume", () =>
    run({
      agent: "pinned",
      enabled: true,
      launch: { model: "sub-provider/sub-model", variant: subVariant },
      selection: { model: "config-provider/config-model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(cfg)
          expect(result.variant).toBeUndefined()
          expect(result.pin).toEqual({ model: cfg })
        }),
      ),
    ),
  )

  for (const enabled of [false, true]) {
    it.live(
      `${enabled ? "applies" : "ignores"} a stored pin when task model selection is ${enabled ? "enabled" : "disabled"}`,
      () =>
        run({ agent: "pinned", enabled, pin: { model: sub, variant: subVariant } }).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              expect(result.prompt).toEqual(enabled ? sub : cfg)
              expect(result.variant).toEqual(enabled ? subVariant : cfgVariant)
              expect(result.pin).toEqual({ model: sub, variant: subVariant })
            }),
          ),
        ),
    )
  }

  for (const enabled of [false, true]) {
    for (const background of [false, true]) {
      it.live(`advertises selection ${enabled} independently of background ${background}`, () =>
        provideTmpdirInstance(
          () =>
            Effect.gen(function* () {
              const tool = yield* TaskTool.pipe(
                Effect.provide(RuntimeFlags.layer({ experimentalBackgroundSubagents: background })),
              )
              const def = yield* tool.init()
              const fields = def.jsonSchema?.properties ?? {}
              for (const field of ["model", "provider", "variant"]) {
                expect(field in fields).toBe(enabled)
                expect(def.jsonSchema?.required ?? []).not.toContain(field)
                if (enabled) expect(fields[field]).toMatchObject({ anyOf: [{ type: "string" }, { type: "null" }] })
              }
              expect("background" in fields).toBe(background)
              expect(def.description.includes("Subagent model selection is enabled")).toBe(enabled)
              if (enabled) {
                expect(def.description).toContain(
                  "Only override model, provider, or variant when the user explicitly requests it",
                )
                expect(def.description).toContain("Omit these fields, or send null")
              }
            }),
          { config: { experimental: { task_model_selection: enabled } } },
        ),
      )
    }
  }

  it.live("keeps selection disabled when the flag is unset", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const tool = yield* TaskTool
          const def = yield* tool.init()
          const fields = def.jsonSchema?.properties ?? {}
          for (const field of ["model", "provider", "variant"]) expect(field in fields).toBe(false)
          expect(def.description.includes("Subagent model selection is enabled")).toBe(false)
        }),
      { config: {} },
    ),
  )

  for (const enabled of [false, true]) {
    for (const example of [
      { state: "completed", model: { ...cfg, variant: cfgVariant } },
      { state: "error", model: { ...cfg, variant: cfgVariant } },
      { state: "completed", model: { ...cfg, variant: undefined } },
      { state: "completed", model: undefined },
    ]) {
      it.live(
        `keeps parent selection ${JSON.stringify(example.model)} on background ${example.state} with selection ${enabled}`,
        () =>
          provideTmpdirInstance(
            () =>
              Effect.gen(function* () {
                const { chat, assistant } = yield* seed("background", inherited)
                const sessions = yield* Session.Service
                const notified = yield* Deferred.make<SessionPrompt.PromptInput>()
                const calls: SessionPrompt.PromptInput[] = []
                const tool = yield* TaskTool.pipe(
                  Effect.provide(RuntimeFlags.layer({ experimentalBackgroundSubagents: true })),
                )
                const def = yield* tool.init()
                const promptOps: TaskPromptOps = {
                  ...stubOps(),
                  prompt: (input) =>
                    Effect.gen(function* () {
                      calls.push(input)
                      if (input.sessionID === chat.id) {
                        yield* Deferred.succeed(notified, input)
                        return reply(input, "done")
                      }
                      if (example.model) {
                        yield* sessions.setAgentModel({
                          sessionID: chat.id,
                          agent: "build",
                          model: {
                            id: example.model.modelID,
                            providerID: example.model.providerID,
                            variant: example.model.variant,
                          },
                          time: Date.now(),
                        })
                      }
                      if (example.state === "error") return yield* Effect.die(new Error("task failed"))
                      return reply(input, "done")
                    }),
                }
                const result = yield* def.execute(
                  {
                    description: "background selection",
                    prompt: "inspect selection",
                    subagent_type: "general",
                    background: true,
                    ...(enabled ? { model: "sub-model", provider: "sub-provider", variant: subVariant } : {}),
                  },
                  {
                    sessionID: chat.id,
                    messageID: assistant.id,
                    agent: "build",
                    abort: new AbortController().signal,
                    extra: { promptOps, namedAgentTypes: ["general"] },
                    messages: [],
                    metadata: () => Effect.void,
                    ask: () => Effect.void,
                  },
                )
                const notice = yield* Deferred.await(notified).pipe(Effect.timeout("5 seconds"))
                expect(result.metadata.model).toEqual(sub)
                expect(result.metadata.variant).toEqual(subVariant)
                expect(calls.at(0)?.model).toEqual(sub)
                expect(calls.at(0)?.variant).toEqual(subVariant)
                expect(notice.model).toEqual(example.model ? cfg : parent)
                expect(notice.variant).toEqual(example.model ? example.model.variant : inherited)
                expect(notice.parts).toEqual([
                  expect.objectContaining({
                    type: "text",
                    synthetic: true,
                    text: expect.stringContaining(`state="${example.state}"`),
                  }),
                ])
              }),
            {
              config: {
                ...catalog,
                ...(!enabled ? { subagent_model: "sub-provider/sub-model", subagent_variant: subVariant } : {}),
                experimental: { task_model_selection: enabled },
              },
            },
          ),
      )
    }
  }

  it.live("saved model beats agent config for pinned", () =>
    run({
      agent: "pinned",
      state: { model: { pinned: saved }, variant: { "saved-provider/saved-model": savedVariant } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(saved)
          expect(result.variant).toEqual(savedVariant)
          expect(result.model).toMatchObject({ ...saved, variant: savedVariant })
          expect(result.metadataVariant).toEqual(savedVariant)
        }),
      ),
    ),
  )

  it.live("saved model beats parent for worker", () =>
    run({
      agent: "worker",
      state: { model: { worker: saved }, variant: { "saved-provider/saved-model": savedVariant } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(saved)
          expect(result.variant).toEqual(savedVariant)
          expect(result.model).toMatchObject({ ...saved, variant: savedVariant })
          expect(result.metadataVariant).toEqual(savedVariant)
        }),
      ),
    ),
  )

  it.live("saved model without variant leaves variant undefined", () =>
    run({
      agent: "worker",
      variant: inherited,
      state: { model: { worker: saved } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(saved)
          expect(result.variant).toBeUndefined()
          expect(result.model).toEqual(saved)
          expect(result.metadataVariant).toBeUndefined()
        }),
      ),
    ),
  )

  it.live("task metadata stays JSON-clean when no variant is selected", () =>
    run({
      agent: "worker",
      variant: inherited,
      state: { model: { worker: saved } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.metadataVariant).toBeUndefined()
          expect("variant" in result.metadata).toBe(false)
          const decoded = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(result.metadata)
          expect("variant" in decoded).toBe(false)
        }),
      ),
    ),
  )

  it.live("unrelated saved variant key ignored", () =>
    run({
      agent: "worker",
      state: { model: { worker: saved }, variant: { "other-provider/other-model": savedVariant } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(saved)
          expect(result.variant).toBeUndefined()
          expect(result.model).toEqual(saved)
          expect(result.metadataVariant).toBeUndefined()
        }),
      ),
    ),
  )

  it.live("missing saved entry falls back to agent config for pinned", () =>
    run({
      agent: "pinned",
      state: { model: { worker: saved } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(cfg)
          expect(result.variant).toEqual(cfgVariant)
          expect(result.model).toEqual(cfg)
          expect(result.metadataVariant).toEqual(cfgVariant)
        }),
      ),
    ),
  )

  it.live("configured subagent default model and variant apply to task workers", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "sub-provider/sub-model", subagent_variant: subVariant },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(sub)
          expect(result.variant).toEqual(subVariant)
          expect(result.model).toEqual(sub)
          expect(result.metadataVariant).toEqual(subVariant)
        }),
      ),
    ),
  )

  it.live("per-agent task model remains above the configured subagent default", () =>
    run({
      agent: "pinned",
      variant: inherited,
      config: { subagent_model: "sub-provider/sub-model", subagent_variant: subVariant },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(cfg)
          expect(result.variant).toEqual(cfgVariant)
          expect(result.model).toEqual(cfg)
          expect(result.metadataVariant).toEqual(cfgVariant)
        }),
      ),
    ),
  )

  describe("session subagent choice", () => {
    const choice = sub
    const configured = { subagent_model: "config-provider/config-model" }

    it.live("beats the configured subagent default", () =>
      run({ agent: "worker", variant: inherited, choice, config: configured }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(sub)
            expect(result.model).toEqual(sub)
            expect(result.variant).toBeUndefined()
            expect(result.metadataVariant).toBeUndefined()
          }),
        ),
      ),
    )

    it.live("applies when no subagent default is configured", () =>
      run({ agent: "worker", variant: inherited, choice }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(sub)
            expect(result.model).toEqual(sub)
            expect(result.variant).toBeUndefined()
          }),
        ),
      ),
    )

    it.live("stays below the agent model", () =>
      run({
        agent: "pinned",
        variant: inherited,
        choice,
        config: { subagent_model: "saved-provider/saved-model" },
      }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(cfg)
            expect(result.variant).toEqual(cfgVariant)
            expect(result.model).toEqual(cfg)
          }),
        ),
      ),
    )

    it.live("stays below the saved TUI model", () =>
      run({
        agent: "worker",
        choice,
        state: { model: { worker: saved }, variant: { "saved-provider/saved-model": savedVariant } },
      }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(saved)
            expect(result.variant).toEqual(savedVariant)
          }),
        ),
      ),
    )

    it.live("falls back to the configured default when the chosen model is unavailable", () =>
      run({
        agent: "worker",
        variant: inherited,
        choice: { providerID: "missing-provider", modelID: "missing-model" },
        config: configured,
      }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(cfg)
            expect(result.model).toEqual(cfg)
          }),
        ),
      ),
    )

    it.live("falls back to the parent when the chosen model is unavailable and nothing is configured", () =>
      run({
        agent: "worker",
        variant: inherited,
        choice: { providerID: "missing-provider", modelID: "missing-model" },
      }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(parent)
            expect(result.variant).toEqual(inherited)
            expect(result.model).toEqual(parent)
          }),
        ),
      ),
    )

    it.live("ignores a malformed stored choice", () =>
      run({ agent: "worker", variant: inherited, choice: { providerID: "sub-provider" }, config: configured }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(cfg)
            expect(result.model).toEqual(cfg)
          }),
        ),
      ),
    )

    it.live("loses to an explicit per-task selection", () =>
      run({
        agent: "worker",
        enabled: true,
        choice,
        config: configured,
        selection: { model: "saved-provider/saved-model" },
      }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(saved)
            expect(result.model).toEqual(saved)
          }),
        ),
      ),
    )

    it.live("loses to a stored task pin on resume", () =>
      run({
        agent: "worker",
        enabled: true,
        choice,
        config: configured,
        pin: { model: saved },
      }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(saved)
            expect(result.model).toEqual(saved)
          }),
        ),
      ),
    )

    it.live("is followed on resume without a pin", () =>
      run({
        agent: "worker",
        enabled: true,
        choice,
        config: configured,
        resume: { id: cfg.modelID, providerID: cfg.providerID, variant: cfgVariant },
      }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(sub)
            expect(result.model).toEqual(sub)
            expect(result.pin).toBeUndefined()
          }),
        ),
      ),
    )

    it.live("uses the configured subagent variant when the chosen model supports it", () =>
      run({ agent: "worker", variant: inherited, choice, config: { subagent_variant: subVariant } }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(sub)
            expect(result.variant).toEqual(subVariant)
            expect(result.metadataVariant).toEqual(subVariant)
          }),
        ),
      ),
    )

    it.live("drops the configured subagent variant when the chosen model lacks it", () =>
      run({ agent: "worker", variant: inherited, choice, config: { subagent_variant: cfgVariant } }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(sub)
            expect(result.variant).toBeUndefined()
          }),
        ),
      ),
    )

    it.live("applies a model-specific variant override", () =>
      run({
        agent: "worker",
        variant: inherited,
        choice,
        config: {
          subagent_variant: subVariant,
          subagent_variant_overrides: { "sub-provider/sub-model": overrideVariant },
        },
      }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(sub)
            expect(result.variant).toEqual(overrideVariant)
            expect(result.metadataVariant).toEqual(overrideVariant)
          }),
        ),
      ),
    )

    it.live("keeps the settings variant when the override is stale", () =>
      run({
        agent: "worker",
        variant: inherited,
        choice,
        config: { subagent_variant: subVariant, subagent_variant_overrides: { "sub-provider/sub-model": "gone" } },
      }).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.prompt).toEqual(sub)
            expect(result.variant).toEqual(subVariant)
          }),
        ),
      ),
    )
  })

  it.live("model-specific override replaces an inherited parent variant", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_variant_overrides: { "parent-provider/parent-model": overrideVariant } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(parent)
          expect(result.variant).toEqual(overrideVariant)
          expect(result.model).toEqual(parent)
          expect(result.metadataVariant).toEqual(overrideVariant)
        }),
      ),
    ),
  )

  it.live("model-specific override applies to a custom subagent model and variant", () =>
    run({
      agent: "pinned",
      variant: inherited,
      config: { subagent_variant_overrides: { "config-provider/config-model": overrideVariant } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(cfg)
          expect(result.variant).toEqual(overrideVariant)
          expect(result.model).toEqual(cfg)
          expect(result.metadataVariant).toEqual(overrideVariant)
        }),
      ),
    ),
  )

  it.live("model-specific override follows a saved custom subagent model", () =>
    run({
      agent: "worker",
      state: { model: { worker: saved }, variant: { "saved-provider/saved-model": savedVariant } },
      config: { subagent_variant_overrides: { "saved-provider/saved-model": overrideVariant } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(saved)
          expect(result.variant).toEqual(overrideVariant)
          expect(result.model).toMatchObject({ ...saved, variant: overrideVariant })
          expect(result.metadataVariant).toEqual(overrideVariant)
        }),
      ),
    ),
  )

  it.live("stale model-specific override preserves the resolved variant", () =>
    run({
      agent: "pinned",
      variant: inherited,
      config: { subagent_variant_overrides: { "config-provider/config-model": "gone" } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(cfg)
          expect(result.variant).toEqual(cfgVariant)
          expect(result.model).toEqual(cfg)
          expect(result.metadataVariant).toEqual(cfgVariant)
        }),
      ),
    ),
  )

  it.live("unavailable configured subagent model falls back to the parent model override", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: {
        subagent_model: "missing-provider/missing-model",
        subagent_variant: subVariant,
        subagent_variant_overrides: { "parent-provider/parent-model": overrideVariant },
      },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(parent)
          expect(result.variant).toEqual(overrideVariant)
          expect(result.model).toEqual(parent)
          expect(result.metadataVariant).toEqual(overrideVariant)
        }),
      ),
    ),
  )

  it.live("unavailable configured subagent model falls back to the parent model", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "missing-provider/missing-model", subagent_variant: subVariant },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(parent)
          expect(result.variant).toEqual(inherited)
          expect(result.model).toEqual(parent)
          expect(result.metadataVariant).toEqual(inherited)
        }),
      ),
    ),
  )

  it.live("bare subagent model name resolves to the matching provider model", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "sub-model", subagent_variant: subVariant },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(sub)
          expect(result.variant).toEqual(subVariant)
          expect(result.model).toEqual(sub)
          expect(result.metadataVariant).toEqual(subVariant)
        }),
      ),
    ),
  )

  it.live("bare subagent model name prefers the parent session provider", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "shared-model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual({
            providerID: ProviderV2.ID.make("parent-provider"),
            modelID: ModelV2.ID.make("shared-model"),
          })
          expect(result.variant).toBeUndefined()
        }),
      ),
    ),
  )

  it.live("bare agent model name resolves to the matching provider model", () =>
    run({ agent: "bare", variant: inherited }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(cfg)
          expect(result.variant).toEqual(cfgVariant)
          expect(result.model).toEqual(cfg)
          expect(result.metadataVariant).toEqual(cfgVariant)
        }),
      ),
    ),
  )

  it.live("ambiguous bare subagent model name falls back to the parent model", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "dup-model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(parent)
          expect(result.variant).toEqual(inherited)
          expect(result.model).toEqual(parent)
          expect(result.metadataVariant).toEqual(inherited)
        }),
      ),
    ),
  )

  it.live("bare subagent model id resolves when the display name differs", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "codestral-latest" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual({
            providerID: ProviderV2.ID.make("config-provider"),
            modelID: ModelV2.ID.make("codestral-latest"),
          })
          expect(result.variant).toBeUndefined()
        }),
      ),
    ),
  )

  it.live("bare subagent display name resolves to the matching provider model", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "Codestral (latest)" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual({
            providerID: ProviderV2.ID.make("config-provider"),
            modelID: ModelV2.ID.make("codestral-latest"),
          })
          expect(result.variant).toBeUndefined()
        }),
      ),
    ),
  )

  it.live("model id containing a slash resolves before provider parsing", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "org/model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual({
            providerID: ProviderV2.ID.make("config-provider"),
            modelID: ModelV2.ID.make("org/model"),
          })
          expect(result.variant).toBeUndefined()
        }),
      ),
    ),
  )

  it.live("display name containing a slash resolves before provider parsing", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "Vendor / Model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual({
            providerID: ProviderV2.ID.make("config-provider"),
            modelID: ModelV2.ID.make("slash-name-model"),
          })
          expect(result.variant).toBeUndefined()
        }),
      ),
    ),
  )

  it.live("unknown bare subagent model name falls back to the parent model", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "missing-display-name" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(parent)
          expect(result.variant).toEqual(inherited)
          expect(result.model).toEqual(parent)
          expect(result.metadataVariant).toEqual(inherited)
        }),
      ),
    ),
  )

  it.live("qualified subagent model without a model id falls back to the parent model", () =>
    run({
      agent: "worker",
      variant: inherited,
      config: { subagent_model: "config-provider/" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(parent)
          expect(result.variant).toEqual(inherited)
          expect(result.model).toEqual(parent)
          expect(result.metadataVariant).toEqual(inherited)
        }),
      ),
    ),
  )

  it.live("stale configured subagent variant is ignored without dropping its model", () =>
    run({
      agent: "worker",
      config: { subagent_model: "sub-provider/sub-model", subagent_variant: "gone" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(sub)
          expect(result.variant).toBeUndefined()
          expect(result.model).toEqual(sub)
          expect(result.metadataVariant).toBeUndefined()
        }),
      ),
    ),
  )

  it.live("no file and no agent config inherits the parent model and variant", () =>
    run({
      agent: "worker",
      variant: inherited,
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(parent)
          expect(result.variant).toEqual(inherited)
          expect(result.model).toEqual(parent)
          expect(result.metadataVariant).toEqual(inherited)
        }),
      ),
    ),
  )

  it.live("malformed file ignored and falls back to agent config for pinned", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          process.env.KILO_CLIENT = "cli"
          yield* Effect.promise(async () => {
            await fs.mkdir(Global.Path.state, { recursive: true })
            await fs.writeFile(state, "{bad json")
          })

          const { chat, assistant } = yield* seed("pinned")
          const tool = yield* TaskTool
          const def = yield* tool.init()
          let seen: SessionPrompt.PromptInput | undefined
          const promptOps = stubOps({ onPrompt: (value) => (seen = value) })

          const result = yield* def.execute(
            {
              description: "run pinned",
              prompt: "inspect resolution",
              subagent_type: "pinned",
            },
            {
              sessionID: chat.id,
              messageID: assistant.id,
              agent: "build",
              abort: new AbortController().signal,
              extra: { promptOps, namedAgentTypes: ["pinned"] },
              messages: [],
              metadata: () => Effect.void,
              ask: () => Effect.void,
            },
          )

          expect(seen?.model).toEqual(cfg)
          expect(seen?.variant).toEqual(cfgVariant)
          expect(result.metadata.model).toEqual(cfg)
          expect(result.metadata.variant).toEqual(cfgVariant)
        }),
      {
        config: {
          ...catalog,
          agent: {
            worker: { mode: "subagent" },
            pinned: { mode: "subagent", model: "config-provider/config-model", variant: cfgVariant },
          },
        },
      },
    ),
  )

  it.live("non-CLI client gate ignores saved worker model and uses parent", () =>
    run({
      agent: "worker",
      client: "vscode",
      state: { model: { worker: saved }, variant: { "saved-provider/saved-model": savedVariant } },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(parent)
          expect(result.variant).toBeUndefined()
          expect(result.model).toEqual(parent)
          expect(result.metadataVariant).toBeUndefined()
        }),
      ),
    ),
  )
})

describe("tool.task model allow-list", () => {
  it.live("selects a listed model", () =>
    run({
      agent: "worker",
      enabled: true,
      allowed: ["sub-provider/sub-model"],
      selection: { model: "sub-provider/sub-model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(sub)
        }),
      ),
    ),
  )

  it.live("selects any model when the list is empty", () =>
    run({ agent: "worker", enabled: true, allowed: [], selection: { model: "sub-provider/sub-model" } }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(sub)
        }),
      ),
    ),
  )

  it.live("rejects a model outside the list", () =>
    run({
      agent: "worker",
      enabled: true,
      allowed: ["config-provider/config-model"],
      selection: { model: "sub-provider/sub-model" },
    }).pipe(
      Effect.exit,
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(Exit.isFailure(result)).toBe(true)
          if (Exit.isFailure(result)) {
            expect(Cause.pretty(result.cause)).toContain("is not in experimental.task_models")
            expect(Cause.pretty(result.cause)).toContain("Allowed models: config-provider/config-model")
          }
        }),
      ),
    ),
  )

  it.live("keeps the settings model for a variant-only override", () =>
    run({
      agent: "pinned",
      enabled: true,
      allowed: ["sub-provider/sub-model"],
      selection: { variant: overrideVariant },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(cfg)
          expect(result.variant).toEqual(overrideVariant)
        }),
      ),
    ),
  )

  it.live("rejects resuming a task pinned to a model outside the list", () =>
    run({
      agent: "pinned",
      enabled: true,
      allowed: ["config-provider/config-model"],
      pin: { model: sub, variant: subVariant },
    }).pipe(
      Effect.exit,
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(Exit.isFailure(result)).toBe(true)
          if (Exit.isFailure(result)) expect(Cause.pretty(result.cause)).toContain("is not in experimental.task_models")
        }),
      ),
    ),
  )

  it.live("resumes with an allowed model that replaces the pin", () =>
    run({
      agent: "pinned",
      enabled: true,
      allowed: ["config-provider/config-model"],
      pin: { model: sub, variant: subVariant },
      selection: { model: "config-provider/config-model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(cfg)
          expect(result.pin).toEqual({ model: cfg })
        }),
      ),
    ),
  )

  it.live("does not substitute a similar allowed model for an excluded one", () =>
    run({
      agent: "worker",
      enabled: true,
      allowed: ["config-provider/slash-name-model"],
      selection: { model: "config-model" },
    }).pipe(
      Effect.exit,
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(Exit.isFailure(result)).toBe(true)
          if (Exit.isFailure(result)) expect(Cause.pretty(result.cause)).toContain("is not in experimental.task_models")
        }),
      ),
    ),
  )

  it.live("rejects a provider whose models are all excluded", () =>
    run({
      agent: "worker",
      enabled: true,
      allowed: ["sub-provider/sub-model"],
      selection: { model: "config-model", provider: "config-provider" },
    }).pipe(
      Effect.exit,
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(Exit.isFailure(result)).toBe(true)
          if (Exit.isFailure(result)) expect(Cause.pretty(result.cause)).toContain("is not in experimental.task_models")
        }),
      ),
    ),
  )

  it.live("rejects a variant-only resume of a task pinned to an excluded model", () =>
    run({
      agent: "pinned",
      enabled: true,
      allowed: ["config-provider/config-model"],
      pin: { model: sub, variant: subVariant },
      selection: { variant: overrideVariant },
    }).pipe(
      Effect.exit,
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(Exit.isFailure(result)).toBe(true)
          if (Exit.isFailure(result)) expect(Cause.pretty(result.cause)).toContain("is not in experimental.task_models")
        }),
      ),
    ),
  )

  it.live("matches list entries regardless of case and surrounding spaces", () =>
    run({
      agent: "worker",
      enabled: true,
      allowed: [" Sub-Provider/SUB-model "],
      selection: { model: "sub-provider/sub-model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(sub)
        }),
      ),
    ),
  )

  it.live("picks the allowed provider when the same model name exists elsewhere", () =>
    run({
      agent: "worker",
      enabled: true,
      allowed: ["saved-provider/shared-model"],
      selection: { model: "shared-model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual({
            providerID: ProviderV2.ID.make("saved-provider"),
            modelID: ModelV2.ID.make("shared-model"),
          })
        }),
      ),
    ),
  )

  it.live("omits the allowed list when it is empty", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const tool = yield* TaskTool
          const def = yield* tool.init()
          expect(def.description.includes("Model overrides are limited")).toBe(false)
        }),
      { config: { experimental: { task_model_selection: true, task_models: [] } } },
    ),
  )

  for (const enabled of [false, true]) {
    it.live(
      `${enabled ? "lists" : "omits"} allowed task models when selection is ${enabled ? "enabled" : "disabled"}`,
      () =>
        provideTmpdirInstance(
          () =>
            Effect.gen(function* () {
              const tool = yield* TaskTool
              const def = yield* tool.init()
              expect(def.description.includes("Model overrides are limited to these provider/model IDs")).toBe(enabled)
              expect(def.description.includes("sub-provider/sub-model")).toBe(enabled)
            }),
          { config: { experimental: { task_model_selection: enabled, task_models: ["sub-provider/sub-model"] } } },
        ),
    )
  }
})

describe("tool.task explicit model reasoning effort", () => {
  it.live("uses the per-model subagent effort for an explicit model", () =>
    run({
      agent: "worker",
      enabled: true,
      config: { subagent_variant_overrides: { "sub-provider/sub-model": overrideVariant } },
      selection: { model: "sub-provider/sub-model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(sub)
          expect(result.variant).toEqual(overrideVariant)
          expect(result.metadataVariant).toEqual(overrideVariant)
          expect(result.pin).toEqual({ model: sub })
        }),
      ),
    ),
  )

  it.live("falls back to the default subagent effort for an explicit model", () =>
    run({
      agent: "worker",
      enabled: true,
      config: { subagent_variant: subVariant },
      selection: { model: "sub-provider/sub-model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.variant).toEqual(subVariant)
        }),
      ),
    ),
  )

  it.live("ignores a settings effort the explicit model does not support", () =>
    run({
      agent: "worker",
      enabled: true,
      config: { subagent_variant: cfgVariant },
      selection: { model: "sub-provider/sub-model" },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.variant).toBeUndefined()
        }),
      ),
    ),
  )

  it.live("keeps an explicit effort over settings", () =>
    run({
      agent: "worker",
      enabled: true,
      config: { subagent_variant_overrides: { "sub-provider/sub-model": overrideVariant } },
      selection: { model: "sub-provider/sub-model", variant: subVariant },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.variant).toEqual(subVariant)
        }),
      ),
    ),
  )

  it.live("applies the settings effort when resuming a pinned model without one", () =>
    run({
      agent: "pinned",
      enabled: true,
      config: { subagent_variant_overrides: { "sub-provider/sub-model": overrideVariant } },
      pin: { model: sub },
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.prompt).toEqual(sub)
          expect(result.variant).toEqual(overrideVariant)
        }),
      ),
    ),
  )
})

describe("tool.task session choice lookup", () => {
  type Node = { parentID?: string; metadata?: Record<string, unknown> }
  const stored = (value: unknown) => ({ [KiloSubagentChoice.KEY]: value })
  const tree = (nodes: Record<string, Node>) => (id: string) => Effect.sync(() => nodes[id])

  it.live("reads the calling session first", () =>
    Effect.gen(function* () {
      const found = yield* KiloTask.sessionChoice({
        start: { parentID: "root", metadata: stored(sub) },
        get: () => Effect.die("the walk must stop at the calling session"),
      })
      expect(found).toEqual(sub)
    }),
  )

  it.live("walks up to the root chat's choice", () =>
    Effect.gen(function* () {
      const found = yield* KiloTask.sessionChoice({
        start: { parentID: "mid" },
        get: tree({ mid: { parentID: "root" }, root: { metadata: stored(sub) } }),
      })
      expect(found).toEqual(sub)
    }),
  )

  it.live("prefers the nearest stored choice", () =>
    Effect.gen(function* () {
      const found = yield* KiloTask.sessionChoice({
        start: { parentID: "mid" },
        get: tree({ mid: { parentID: "root", metadata: stored(saved) }, root: { metadata: stored(sub) } }),
      })
      expect(found).toEqual(saved)
    }),
  )

  it.live("skips a malformed choice and keeps walking", () =>
    Effect.gen(function* () {
      const found = yield* KiloTask.sessionChoice({
        start: { parentID: "mid", metadata: stored("bad") },
        get: tree({
          mid: { parentID: "root", metadata: stored({ providerID: "x" }) },
          root: { metadata: stored(sub) },
        }),
      })
      expect(found).toEqual(sub)
    }),
  )

  it.live("finds nothing without a stored choice", () =>
    Effect.gen(function* () {
      const found = yield* KiloTask.sessionChoice({
        start: { parentID: "root" },
        get: tree({ root: {} }),
      })
      expect(found).toBeUndefined()
    }),
  )

  it.live("ends the walk when an ancestor is missing", () =>
    Effect.gen(function* () {
      const found = yield* KiloTask.sessionChoice({
        start: { parentID: "gone" },
        get: tree({ root: { metadata: stored(sub) } }),
      })
      expect(found).toBeUndefined()
    }),
  )

  it.live("stops after 16 hops", () =>
    Effect.gen(function* () {
      const chain = Object.fromEntries(
        Array.from({ length: 40 }, (_, index) => [
          `s${index}`,
          index === 19 ? { metadata: stored(sub) } : { parentID: `s${index + 1}` },
        ]),
      )
      const reached = yield* KiloTask.sessionChoice({ start: { parentID: "s4" }, get: tree(chain) })
      const far = yield* KiloTask.sessionChoice({ start: { parentID: "s3" }, get: tree(chain) })
      expect(reached).toEqual(sub)
      expect(far).toBeUndefined()
    }),
  )

  it.live("terminates on a parent cycle", () =>
    Effect.gen(function* () {
      const found = yield* KiloTask.sessionChoice({
        start: { parentID: "a" },
        get: tree({ a: { parentID: "b" }, b: { parentID: "a" } }),
      })
      expect(found).toBeUndefined()
    }),
  )

  it.live("follows the root chat's choice from a real nested session", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const root = yield* sessions.create({ title: "Root" })
        yield* sessions.setMetadata({ sessionID: root.id, metadata: stored(sub) })
        const mid = yield* sessions.create({ parentID: root.id, title: "Mid" })
        const leaf = yield* sessions.create({ parentID: mid.id, title: "Leaf" })
        const found = yield* KiloTask.sessionChoice({
          start: leaf,
          get: (id) =>
            sessions.get(SessionID.make(id)).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(undefined))),
        })
        expect(found).toEqual(sub)
      }),
    ),
  )
})
