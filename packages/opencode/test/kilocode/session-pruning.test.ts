import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { EventV2Bridge } from "@/event-v2-bridge"
import * as KiloReasoningMarker from "@/kilocode/session/reasoning-marker"
import * as KiloToolHistory from "@/kilocode/session/tool-history"
import { Session } from "@/session/session"
import { SessionCompaction } from "@/session/compaction"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, type SessionID } from "@/session/schema"
import { ProviderTest } from "../fake/provider"
import { seedProject, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([SessionCompaction.node, Session.node, SessionProjector.node, Database.node, EventV2Bridge.node]),
  ),
)
const model = ProviderTest.model()
const config = { compaction: { prune: true } }

const user = Effect.fnUntraced(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const message = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    sessionID,
    role: "user",
    agent: "general",
    model: { providerID: model.providerID, modelID: model.id },
    time: { created: Date.now() },
  })
  yield* sessions.updatePart({
    id: PartID.ascending(),
    sessionID,
    messageID: message.id,
    type: "text",
    text: "Complete the task",
  })
  return message
})

const setup = Effect.gen(function* () {
  yield* seedProject
  const sessions = yield* Session.Service
  const root = yield* sessions.create({})
  const child = yield* sessions.create({ parentID: root.id })
  return yield* user(child.id)
})

const assistant = Effect.fnUntraced(function* (
  parent: MessageV2.User,
  opts: Partial<Pick<MessageV2.Assistant, "time" | "finish" | "summary" | "error">> = {},
) {
  const sessions = yield* Session.Service
  const test = yield* TestInstance
  const time = Date.now()
  return yield* sessions.updateMessage({
    id: MessageID.ascending(),
    sessionID: parent.sessionID,
    parentID: parent.id,
    role: "assistant",
    agent: "general",
    mode: "general",
    modelID: model.id,
    providerID: model.providerID,
    path: { cwd: test.directory, root: test.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: time, completed: time },
    finish: "tool-calls",
    ...opts,
  })
})

const step = Effect.fnUntraced(function* (
  parent: MessageV2.User,
  output: string,
  opts: { tool?: string; completed?: boolean; compacted?: number } = {},
) {
  const sessions = yield* Session.Service
  const time = Date.now()
  const message = yield* assistant(
    parent,
    opts.completed === false ? { time: { created: time }, finish: undefined } : {},
  )
  return yield* sessions.updatePart({
    id: PartID.ascending(),
    sessionID: parent.sessionID,
    messageID: message.id,
    type: "tool",
    tool: opts.tool ?? "bash",
    callID: crypto.randomUUID(),
    state: {
      status: "completed",
      input: { command: "pwd" },
      output,
      title: "result",
      metadata: {},
      time: { start: time, end: time, compacted: opts.compacted },
    },
  })
})

const summary = Effect.fnUntraced(function* (parent: MessageV2.User) {
  const sessions = yield* Session.Service
  const message = yield* assistant(parent, { summary: true, finish: "stop" })
  yield* sessions.updatePart({
    id: PartID.ascending(),
    sessionID: parent.sessionID,
    messageID: message.id,
    type: "text",
    text: "Summary of completed work",
  })
})

const tools = Effect.fnUntraced(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const messages = yield* sessions.messages({ sessionID })
  return messages.flatMap((message) => message.parts).filter((part) => part.type === "tool")
})

const marked = (parts: MessageV2.ToolPart[]) =>
  parts.map((part) => part.state.status === "completed" && !!part.state.time.compacted)

const outputs = Array.from({ length: 6 }, (_, index) => String(index).repeat(80_000))

describe("single-turn tool-output pruning", () => {
  it.instance(
    "prunes old subagent outputs while preserving two completed steps and the token budget",
    Effect.gen(function* () {
      const parent = yield* setup
      const sessions = yield* Session.Service
      const compact = yield* SessionCompaction.Service
      const parts: MessageV2.ToolPart[] = []
      for (const output of outputs) parts.push(yield* step(parent, output))

      yield* compact.prune({ sessionID: parent.sessionID })

      expect(marked(yield* tools(parent.sessionID))).toEqual([true, true, false, false, false, false])
      const messages = yield* sessions.messages({ sessionID: parent.sessionID })
      expect(messages.filter((message) => message.info.role === "user")).toHaveLength(1)
      const converted = yield* MessageV2.toModelMessagesEffect(messages, model)
      expect(converted.flatMap((message) => (message.role === "tool" ? message.content : []))).toEqual(
        parts.map((part, index) => ({
          type: "tool-result",
          toolCallId: part.callID,
          toolName: "bash",
          output: { type: "text", value: index < 2 ? "[Old tool result content cleared]" : (outputs.at(index) ?? "") },
        })),
      )
    }),
    { config },
  )

  it.instance(
    "does not count an in-flight assistant as a completed step",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      yield* step(parent, "x".repeat(200_000))
      yield* step(parent, "recent")
      yield* assistant(parent, { time: { created: Date.now() } })

      yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit" })

      expect(marked(yield* tools(parent.sessionID))).toEqual([false, false])
    }),
  )

  for (const attempt of [
    { name: "failed", info: { error: new MessageV2.AbortedError({ message: "aborted" }).toObject() } },
    { name: "preflight", info: { finish: undefined } },
    { name: "provider-error", info: { finish: "error" } },
  ]) {
    it.instance(
      `does not count a ${attempt.name} assistant as a completed step`,
      Effect.gen(function* () {
        const parent = yield* setup
        const compact = yield* SessionCompaction.Service
        yield* step(parent, "x".repeat(200_000))
        yield* step(parent, "recent")
        yield* assistant(parent, attempt.info)

        yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit" })

        expect(marked(yield* tools(parent.sessionID))).toEqual([false, false])
      }),
    )
  }

  it.instance(
    "does not prune when eligible output only reaches the minimum",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      for (const output of outputs.slice(1)) yield* step(parent, output)

      yield* compact.prune({ sessionID: parent.sessionID })

      expect(marked(yield* tools(parent.sessionID))).toEqual([false, false, false, false, false])
    }),
    { config },
  )

  it.instance(
    "preserves protected skill output while pruning eligible tools",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      const skill = yield* step(parent, "s".repeat(200_000), { tool: "skill" })
      yield* step(parent, "x".repeat(200_000))
      yield* step(parent, "recent one")
      yield* step(parent, "recent two")

      yield* compact.prune({ sessionID: parent.sessionID })

      const parts = yield* tools(parent.sessionID)
      expect(marked(parts)).toEqual([false, true, false, false])
      expect(parts.at(0)).toEqual(skill)
    }),
    { config },
  )

  it.instance(
    "keeps user-turn pruning for old messages without completion timestamps",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      yield* step(parent, "x".repeat(200_000), { completed: false })
      const second = yield* user(parent.sessionID)
      yield* step(second, "y".repeat(200_000))
      const third = yield* user(parent.sessionID)
      yield* step(third, "z".repeat(200_000))

      yield* compact.prune({ sessionID: parent.sessionID })

      expect(marked(yield* tools(parent.sessionID))).toEqual([true, false, false])
    }),
    { config },
  )

  it.instance(
    "does not activate step-based pruning before a recent summary",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      yield* step(parent, "x".repeat(200_000))
      const marker = yield* user(parent.sessionID)
      yield* summary(marker)
      yield* step(marker, "recent")

      yield* compact.prune({ sessionID: parent.sessionID, reason: "post-compaction" })

      expect(marked(yield* tools(parent.sessionID))).toEqual([false, false])
    }),
  )

  it.instance(
    "preserves user-turn cleanup across a recent compaction summary",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      yield* step(parent, "x".repeat(200_000))
      const marker = yield* user(parent.sessionID)
      yield* summary(marker)
      const continuation = yield* user(parent.sessionID)
      yield* step(continuation, "recent one")
      yield* step(continuation, "recent two")

      yield* compact.prune({ sessionID: parent.sessionID, reason: "post-compaction" })

      expect(marked(yield* tools(parent.sessionID))).toEqual([true, false, false])
    }),
  )

  it.instance(
    "does not treat a failed compaction summary as a prune boundary",
    Effect.gen(function* () {
      // Regression for #15165: a failed summary hides no history, so stopping at it
      // left old outputs in the payload and every payload-limit prune found nothing.
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      for (const output of outputs.slice(0, 2)) yield* step(parent, output)
      yield* assistant(parent, {
        summary: true,
        finish: "error",
        error: new MessageV2.AbortedError({ message: "aborted" }).toObject(),
      })
      for (const output of outputs.slice(2)) yield* step(parent, output)

      yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit" })

      expect(marked(yield* tools(parent.sessionID))).toEqual([true, true, false, false, false, false])
    }),
  )

  it.instance(
    "stops at an already compacted tool output",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      yield* step(parent, "old".repeat(80_000))
      yield* step(parent, "cleared", { compacted: 1 })
      for (const output of outputs) yield* step(parent, output)

      yield* compact.prune({ sessionID: parent.sessionID })

      const parts = yield* tools(parent.sessionID)
      expect(marked(parts)).toEqual([false, true, true, true, false, false, false, false])
      expect(parts.at(1)?.state).toMatchObject({ time: { compacted: 1 } })
    }),
    { config },
  )

  it.instance(
    "scans supplied messages instead of reloading the session",
    Effect.gen(function* () {
      const parent = yield* setup
      const sessions = yield* Session.Service
      const compact = yield* SessionCompaction.Service
      const parts: MessageV2.ToolPart[] = []
      for (const output of outputs) parts.push(yield* step(parent, output))
      const old = new Set(parts.slice(0, 2).map((part) => part.messageID))
      const messages = (yield* sessions.messages({ sessionID: parent.sessionID })).filter(
        (message) => !old.has(message.info.id),
      )

      const cleared = yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit", messages })

      expect(cleared).toBe(0)
      expect(marked(yield* tools(parent.sessionID))).toEqual([false, false, false, false, false, false])
    }),
  )

  it.instance(
    "marks supplied parts but persists the stored part",
    Effect.gen(function* () {
      const parent = yield* setup
      const sessions = yield* Session.Service
      const compact = yield* SessionCompaction.Service
      for (const output of outputs) yield* step(parent, output)
      const messages = yield* sessions.messages({ sessionID: parent.sessionID })
      const supplied = messages.flatMap((message) => message.parts).filter((part) => part.type === "tool")
      for (const part of supplied) if (part.state.status === "completed") part.state.title = "transformed"

      const cleared = yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit", messages })

      expect(cleared).toBe(2)
      expect(marked(supplied)).toEqual([true, true, false, false, false, false])
      const stored = yield* tools(parent.sessionID)
      expect(marked(stored)).toEqual([true, true, false, false, false, false])
      expect(stored.map((part) => part.state.status === "completed" && part.state.title)).toEqual(
        Array(6).fill("result"),
      )
      expect(stored.map((part) => part.state.status === "completed" && part.state.output)).toEqual(outputs)
    }),
  )

  it.instance(
    "clears a smaller minimum only when the policy asks for it",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      for (const output of [...outputs, "6".repeat(80_000)]) yield* step(parent, output)

      expect(yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit", minimum: 75_000 })).toBe(0)
      expect(marked(yield* tools(parent.sessionID))).toEqual(Array(7).fill(false))

      expect(yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit", minimum: 20_000 })).toBe(3)
      expect(marked(yield* tools(parent.sessionID))).toEqual([true, true, true, false, false, false, false])
    }),
  )

  it.instance(
    "does not count outputs that a manual clear already removed",
    Effect.gen(function* () {
      const parent = yield* setup
      const sessions = yield* Session.Service
      const compact = yield* SessionCompaction.Service
      const parts: MessageV2.ToolPart[] = []
      for (const output of outputs) parts.push(yield* step(parent, output))
      for (const part of parts.slice(0, 2)) {
        if (part.state.status !== "completed") continue
        yield* sessions.updatePart(KiloToolHistory.mark({ ...part, state: part.state }, Date.now()))
      }

      expect(yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit" })).toBe(0)

      const stored = yield* tools(parent.sessionID)
      expect(stored.map((part) => part.state.status === "completed" && part.state.time.compacted)).toEqual(
        Array(6).fill(undefined),
      )
    }),
  )

  for (const reason of ["normal", "payload-limit"] as const) {
    it.instance(
      reason === "normal" ? "keeps normal pruning opt-in" : "honors explicitly disabled payload pruning",
      Effect.gen(function* () {
        const parent = yield* setup
        const compact = yield* SessionCompaction.Service
        for (const output of outputs) yield* step(parent, output)

        yield* compact.prune({ sessionID: parent.sessionID, reason })

        expect(marked(yield* tools(parent.sessionID))).toEqual([false, false, false, false, false, false])
      }),
      { config: { compaction: { prune: reason === "normal" ? undefined : false } } },
    )
  }
})

const thought = Effect.fnUntraced(function* (
  parent: MessageV2.User,
  text: string,
  metadata?: Record<string, unknown>,
) {
  const sessions = yield* Session.Service
  const message = yield* assistant(parent)
  const time = Date.now()
  return yield* sessions.updatePart({
    id: PartID.ascending(),
    sessionID: parent.sessionID,
    messageID: message.id,
    type: "reasoning",
    text,
    metadata,
    time: { start: time, end: time },
  })
})

// One reasoning part per user turn, oldest first.
const turns = Effect.fnUntraced(function* (first: MessageV2.User, metadata?: Record<string, unknown>) {
  const parts: SessionV1.ReasoningPart[] = []
  for (const [index, output] of outputs.entries()) {
    const parent = index === 0 ? first : yield* user(first.sessionID)
    parts.push(yield* thought(parent, output, metadata))
  }
  return parts
})

const thinking = Effect.fnUntraced(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const messages = yield* sessions.messages({ sessionID })
  return messages.flatMap((message) => message.parts).filter((part) => part.type === "reasoning")
})

const wiped = (parts: SessionV1.ReasoningPart[]) => parts.map((part) => KiloReasoningMarker.cleared(part))

describe("reasoning pruning", () => {
  it.instance(
    "clears old reasoning in the same pass and omits it from replay",
    Effect.gen(function* () {
      const parent = yield* setup
      const sessions = yield* Session.Service
      const compact = yield* SessionCompaction.Service
      yield* turns(parent)

      const cleared = yield* compact.prune({ sessionID: parent.sessionID })

      expect(cleared).toBe(2)
      expect(wiped(yield* thinking(parent.sessionID))).toEqual([true, true, false, false, false, false])
      const converted = yield* MessageV2.toModelMessagesEffect(
        yield* sessions.messages({ sessionID: parent.sessionID }),
        model,
      )
      const texts = converted.flatMap((message) =>
        message.role === "assistant" && Array.isArray(message.content)
          ? message.content.flatMap((part) => (part.type === "reasoning" ? [part.text] : []))
          : [],
      )
      expect(texts).toEqual(outputs.slice(2))
    }),
    { config },
  )

  it.instance(
    "shares one protect window and one minimum with tool output",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      // Three turns of one reasoning part and one tool output, 20k tokens each. Each kind alone leaves
      // only 20k outside the 40k window, which does not pass the minimum; together the oldest pair does.
      for (const index of [0, 1, 2]) {
        const item = index === 0 ? parent : yield* user(parent.sessionID)
        yield* thought(item, outputs.at(index * 2) ?? "")
        yield* step(item, outputs.at(index * 2 + 1) ?? "")
      }

      const cleared = yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit" })

      expect(cleared).toBe(2)
      expect(marked(yield* tools(parent.sessionID))).toEqual([true, false, false])
      expect(wiped(yield* thinking(parent.sessionID))).toEqual([true, false, false])
    }),
  )

  it.instance(
    "keeps reasoning inside the live turn",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      for (const output of outputs) yield* thought(parent, output)

      const cleared = yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit" })

      expect(cleared).toBe(0)
      expect(wiped(yield* thinking(parent.sessionID))).toEqual(Array(6).fill(false))
    }),
  )

  it.instance(
    "leaves provider-signed reasoning alone",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      yield* turns(parent, { anthropic: { signature: "sig" } })

      const cleared = yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit" })

      expect(cleared).toBe(0)
      expect(wiped(yield* thinking(parent.sessionID))).toEqual(Array(6).fill(false))
    }),
  )

  it.instance(
    "marks supplied reasoning but persists the stored part",
    Effect.gen(function* () {
      const parent = yield* setup
      const sessions = yield* Session.Service
      const compact = yield* SessionCompaction.Service
      yield* turns(parent)
      const messages = yield* sessions.messages({ sessionID: parent.sessionID })
      const supplied = messages.flatMap((message) => message.parts).filter((part) => part.type === "reasoning")
      for (const part of supplied) part.time.start = 0

      const cleared = yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit", messages })

      expect(cleared).toBe(2)
      expect(wiped(supplied)).toEqual([true, true, false, false, false, false])
      const stored = yield* thinking(parent.sessionID)
      expect(wiped(stored)).toEqual([true, true, false, false, false, false])
      expect(stored.map((part) => part.time.start > 0)).toEqual(Array(6).fill(true))
      expect(stored.map((part) => part.text)).toEqual(outputs)
    }),
  )

  it.instance(
    "does not clear reasoning when pruning is disabled",
    Effect.gen(function* () {
      const parent = yield* setup
      const compact = yield* SessionCompaction.Service
      yield* turns(parent)

      yield* compact.prune({ sessionID: parent.sessionID, reason: "payload-limit" })

      expect(wiped(yield* thinking(parent.sessionID))).toEqual(Array(6).fill(false))
    }),
    { config: { compaction: { prune: false } } },
  )
})
