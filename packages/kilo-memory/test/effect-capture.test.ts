import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, rm } from "fs/promises"
import os from "os"
import path from "path"
import { Cause, Effect, Exit, Fiber } from "effect"
import { digestPrompt, typedPrompt } from "../src/capture/capture"
import { MemoryOperations } from "../src/capture/operations"
import { MemoryReport } from "../src/capture/report"
import { MemoryTwins } from "../src/capture/twins"
import { MemoryCapture } from "../src/effect/capture"
import { MemoryEvents } from "../src/effect/events"
import { KiloMemory } from "../src/effect/index"
import { MemoryLog } from "../src/effect/log"
import type { MemoryPorts } from "../src/effect/ports"
import { MemoryService } from "../src/effect/service"
import { MemoryTimers } from "../src/effect/timers"
import { MemoryTurn } from "../src/effect/turn"
import { MemorySchema } from "../src/schema"
import { MemorySlug } from "../src/slug"
import { MemoryFs } from "../src/storage/fs"
import { MemoryMarkdown } from "../src/storage/markdown"
import { MemoryPaths } from "../src/storage/paths"
import { MemoryFiles } from "../src/storage/store"

async function tmp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-memory-effect-"))
  return {
    root: path.join(dir, "memory"),
    async done() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

const USAGE = { inputTokens: { total: 12 }, outputTokens: { total: 8 } }

function view(over: Partial<MemoryPorts.TurnView> = {}): MemoryPorts.TurnView {
  return {
    user: "what commands are needed for this repo setup?",
    assistant: "Use bun install, then bun test ./test from packages/opencode.",
    recent: "User: setup?\n\nAssistant: bun install then bun test.",
    lastAssistantID: "msg_assistant",
    sessionModel: { providerID: "test", modelID: "fake-memory-model" },
    recalledMemory: false,
    diffs: [],
    ...over,
  }
}

/** Session port that always surfaces the given turn (or none). */
function session(turn: MemoryPorts.TurnView | undefined): MemoryPorts.SessionPort {
  return {
    readTurn: () => Effect.succeed(turn),
    get: () => Effect.succeed({ parentID: undefined }),
  }
}

/** Model port that answers digest/typed calls from canned JSON, keyed by system prompt so it is
 * order-independent (digest and typed run concurrently). */
function model(input: {
  digest: string
  typed: string
  fallback?: string
  fail?: Error
  onRun?: (system: string) => void
}): MemoryPorts.ModelPort {
  return {
    resolve: () => Effect.succeed({ handle: {}, ...(input.fallback ? { fallback: { reason: input.fallback } } : {}) }),
    run: async ({ system }) => {
      input.onRun?.(system)
      if (system === typedPrompt && input.fail) throw input.fail
      const text = system === digestPrompt ? input.digest : system === typedPrompt ? input.typed : "{}"
      return { text, usage: USAGE }
    },
  }
}

function run(input: {
  root: string
  session: MemoryPorts.SessionPort
  model: MemoryPorts.ModelPort
  memoryModel?: string
  reason?: "completed" | "interrupted" | "error"
  bypassInterval?: boolean
}) {
  return Effect.runPromise(
    MemoryCapture.turn({
      root: input.root,
      sessionID: "ses_effect",
      session: input.session,
      model: input.model,
      memoryModel: input.memoryModel,
      reason: input.reason ?? "completed",
      bypassInterval: input.bypassInterval,
    }).pipe(Effect.provideService(MemoryService.Service, MemoryService.make())),
  )
}

describe("MemoryCapture (fake ports)", () => {
  test("turn-close typed LLM saves environment memory", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo setup","summary":"Explored repo setup commands. Next step: verify memory tests."}',
          typed:
            '{"operations":[{"op":"upsert_environment_fact","section":"Commands","key":"cli_memory_tests","value":"Run bun test ./test from packages/opencode."}],"skipped":[]}',
        }),
      })

      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      if (!("tokens" in result)) throw new Error("expected capture to save memory")
      expect(result.tokens).toBeGreaterThan(0)

      const shown = await KiloMemory.show({ root: t.root })
      expect(shown.sources.environment).toContain("cli_memory_tests")
    } finally {
      await t.done()
    }
  })

  test("turn-close save publishes two saved detail events", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })

      await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: "{}",
          typed:
            '{"operations":[{"op":"upsert_environment_fact","section":"Commands","key":"test","value":"bun test"}],"skipped":[]}',
        }),
      })

      expect(events.filter((item) => item.detail?.type === "saved")).toHaveLength(2)
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("typed capture publishes and persists saved versus updated items", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      await KiloMemory.apply({
        root: t.root,
        ops: [{ action: "add", file: "project.md", section: "Facts", key: "existing", text: "Old value." }],
      })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })

      await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: "{}",
          typed: JSON.stringify({
            operations: [
              { op: "upsert_project_fact", key: "new_fact", value: "A new value." },
              { op: "upsert_project_fact", key: "existing", value: "A changed value." },
            ],
            skipped: [],
          }),
        }),
      })

      const checking = events.find((item) => item.capture?.status === "checking")
      const final = events.find((item) => item.capture?.status === "done")
      const saved = await MemoryReport.list(t.root, "ses_effect")
      expect(checking?.capture).toMatchObject({ status: "checking", messageID: "msg_assistant" })
      expect(final?.capture?.items).toEqual([
        { action: "saved", file: "project.md", section: "Facts", key: "new_fact", text: "A new value." },
        { action: "updated", file: "project.md", section: "Facts", key: "existing", text: "A changed value." },
      ])
      expect(saved).toHaveLength(1)
      expect(saved[0]?.items).toEqual(final?.capture?.items)
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("typed capture stays successful when its report cannot be persisted", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
      const captures = MemoryPaths.files(t.root).captures
      const id = MemorySlug.safe("ses_effect", { max: MemorySlug.max.label, fallback: "session" })
      await MemoryFs.dir(path.join(captures, `${id}_${MemorySlug.hash("ses_effect", "id")}.json`))

      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: "{}",
          typed:
            '{"operations":[{"op":"upsert_environment_fact","section":"Commands","key":"report_failure","value":"The save still completed."}],"skipped":[]}',
        }),
      })

      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      expect(events.flatMap((item) => (item.capture ? [item.capture.status] : []))).toEqual(["checking", "done"])
      expect(warnings).toContainEqual({
        message: "memory capture report write failed",
        meta: { err: expect.stringContaining("memory path is not a file") },
      })
    } finally {
      MemoryLog.setWarn(() => {})
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("typed capture ignores an invalid report from another session", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      const other = path.join(MemoryPaths.files(t.root).captures, "other_session.json")
      const raw = "{ invalid json"
      await MemoryFs.write(other, raw)

      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: "{}",
          typed:
            '{"operations":[{"op":"upsert_environment_fact","section":"Commands","key":"invalid_other_report","value":"The save completed."}],"skipped":[]}',
        }),
      })

      const captures = events.flatMap((item) => (item.capture ? [item.capture] : []))
      const final = captures.find((item) => item.status === "done")
      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      expect(final).toMatchObject({ status: "done", messageID: "msg_assistant" })
      expect(captures.some((item) => item.status === "error")).toBe(false)
      expect(await MemoryReport.list(t.root, "ses_effect")).toEqual([final])
      expect(await MemoryFs.read(other)).toBe(raw)
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("typed capture with no operations publishes a done empty outcome", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })

      await run({
        root: t.root,
        session: session(view()),
        model: model({ digest: "{}", typed: '{"operations":[],"skipped":[]}' }),
      })

      const final = events.find((item) => item.capture?.status === "done")?.capture
      expect(final).toMatchObject({ status: "done", items: [], skipped: [] })
      expect(await MemoryReport.list(t.root, "ses_effect")).toHaveLength(1)
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("typed model failure publishes and persists an error outcome", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })

      await run({
        root: t.root,
        session: session(view()),
        model: model({ digest: "{}", typed: "{}", fail: new Error("typed exploded") }),
      })

      const final = events.find((item) => item.capture?.status === "error")?.capture
      expect(final).toMatchObject({ status: "error", error: "typed exploded" })
      expect(await MemoryReport.list(t.root, "ses_effect")).toEqual([final])
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("turn close publishes an error outcome when applying a real source failure", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      const file = MemoryPaths.files(t.root).project
      const faulty: MemoryPorts.ModelPort = {
        resolve: () => Effect.succeed({ handle: {} }),
        run: async ({ system }) => {
          if (system === typedPrompt) {
            await rm(file)
            await mkdir(file)
            return {
              text: '{"operations":[{"op":"upsert_project_fact","key":"broken","value":"value"}],"skipped":[]}',
              usage: USAGE,
            }
          }
          return { text: "{}", usage: USAGE }
        },
      }
      const service = MemoryService.make()

      await Effect.runPromise(
        MemoryTurn.close({
          root: t.root,
          sessionID: "ses_effect",
          reason: "completed",
          session: session(view()),
          model: faulty,
          admit: (work) => work,
        }).pipe(Effect.provideService(MemoryService.Service, service)),
      )

      const captures = events.flatMap((item) => (item.capture ? [item.capture] : []))
      const saved = await MemoryReport.list(t.root, "ses_effect")
      expect(captures.map((item) => item.status)).toEqual(["checking", "error"])
      expect(saved.at(-1)?.status).toBe("error")
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("turn close preserves reporting when the model cause cannot stringify", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      const failure = Object.create(null) as object
      const faulty: MemoryPorts.ModelPort = {
        resolve: () => Effect.fail(failure),
        run: async () => ({ text: "{}", usage: USAGE }),
      }

      await Effect.runPromise(
        MemoryTurn.close({
          root: t.root,
          sessionID: "ses_effect",
          reason: "completed",
          session: session(view()),
          model: faulty,
          admit: (work) => work,
        }).pipe(Effect.provideService(MemoryService.Service, MemoryService.make())),
      )

      expect(events.flatMap((item) => (item.capture ? [item.capture.status] : []))).toEqual(["checking", "error"])
      expect(await MemoryReport.list(t.root, "ses_effect")).toHaveLength(1)
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("clears a stale pending capture before a run that fails before checking", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      MemoryReport.begin({ root: t.root, sessionID: "ses_effect", messageID: "old" })
      const broken: MemoryPorts.SessionPort = {
        readTurn: () => Effect.fail(new Error("turn read failed")),
        get: () => Effect.succeed({ parentID: undefined }),
      }

      await Effect.runPromise(
        MemoryTurn.close({
          root: t.root,
          sessionID: "ses_effect",
          reason: "completed",
          session: broken,
          model: model({ digest: "{}", typed: "{}" }),
          admit: (work) => work,
        }).pipe(Effect.provideService(MemoryService.Service, MemoryService.make())),
      )

      expect(events.flatMap((item) => (item.capture ? [item.capture.status] : []))).toEqual([])
      expect(await MemoryReport.list(t.root, "ses_effect")).toEqual([])
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("interrupting a typed turn publishes a live-only cancelled outcome", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    const called = Promise.withResolvers<void>()
    const blocked = new Promise<never>(() => {})
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      const blocking: MemoryPorts.ModelPort = {
        resolve: () => Effect.succeed({ handle: {} }),
        run: async ({ system }) => {
          if (system === typedPrompt) {
            called.resolve()
            return await blocked
          }
          return { text: "{}", usage: USAGE }
        },
      }
      const fiber = Effect.runFork(
        MemoryTurn.close({
          root: t.root,
          sessionID: "ses_effect",
          reason: "completed",
          session: session(view()),
          model: blocking,
          admit: (work) => work,
        }).pipe(Effect.provideService(MemoryService.Service, MemoryService.make())),
      )
      await called.promise
      await Effect.runPromise(Fiber.interrupt(fiber))
      const exit = await Effect.runPromise(Fiber.await(fiber))

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true)
      expect(events.flatMap((item) => (item.capture ? [item.capture.status] : []))).toEqual(["checking", "cancelled"])
      expect(events.find((item) => item.capture?.status === "cancelled")).toMatchObject({
        state: "skipped",
        reason: "cancelled",
      })
      expect(events.some((item) => item.capture?.status === "error")).toBe(false)
      expect(await MemoryReport.list(t.root, "ses_effect")).toEqual([])
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("carries a budget pick into the published and persisted capture outcome", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true, dedupe: true } })
      const source = [
        "## Facts",
        ...Array.from(
          { length: 600 },
          (_, index) => `- existing_memory_record_${index}_${"x".repeat(32)} :: Stored project detail ${index}.`,
        ),
      ].join("\n")
      await MemoryFiles.writeSource(t.root, "project.md", source)
      const state = await MemoryFiles.readState(t.root)
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })

      const result = await run({
        root: t.root,
        session: session(view({ lastAssistantID: "msg_budget" })),
        model: model({
          digest: "{}",
          typed:
            '{"operations":[{"op":"upsert_project_fact","key":"new_budget_fact","value":"A new durable fact."}],"skipped":[]}',
        }),
      })

      const final = events.find((item) => item.capture?.status === "done")?.capture
      const saved = await MemoryReport.list(t.root, "ses_effect")
      const pick = final?.pick
      if (!pick) throw new Error("expected a budget pick")
      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      expect(Number(pick.bytes) > Number(pick.budget)).toBe(true)
      expect(pick).toMatchObject({ status: "budget", bytes: expect.any(Number) })
      expect(pick.budget).toBe(state.limits.maxConsolidationInputBytes)
      expect(saved[0]?.pick).toEqual(pick)
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("successful typed capture clears pending before a later pre-check failure", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      const first = await run({
        root: t.root,
        session: session(view({ lastAssistantID: "message_a" })),
        model: model({
          digest: "{}",
          typed:
            '{"operations":[{"op":"upsert_project_fact","key":"message_a_fact","value":"Saved from message A."}],"skipped":[]}',
        }),
      })
      const saved = await MemoryReport.list(t.root, "ses_effect")
      const broken: MemoryPorts.SessionPort = {
        readTurn: () => Effect.fail(new Error("later turn read failed")),
        get: () => Effect.succeed({ parentID: undefined }),
      }

      await Effect.runPromise(
        MemoryTurn.close({
          root: t.root,
          sessionID: "ses_effect",
          reason: "completed",
          session: broken,
          model: model({ digest: "{}", typed: "{}" }),
          admit: (work) => work,
        }).pipe(Effect.provideService(MemoryService.Service, MemoryService.make())),
      )

      expect(first).toMatchObject({ skipped: false, operationCount: 1 })
      expect(events.flatMap((item) => (item.capture?.status === "error" ? [item.capture] : []))).toEqual([])
      expect(await MemoryReport.list(t.root, "ses_effect")).toEqual(saved)
      expect(saved[0]).toMatchObject({ messageID: "message_a", status: "done" })
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("deferred idle flush publishes an error outcome when applying a real source failure", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    const done = Promise.withResolvers<MemoryEvents.Status>()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      await MemoryFiles.writeSession(t.root, {
        sessionID: "ses_effect",
        summary: "Previous digest.",
        max: MemorySchema.maxStoredDigestSummary,
        time: Date.now(),
      })
      const state = await MemoryFiles.readState(t.root)
      await MemoryFiles.writeState(t.root, {
        ...state,
        stats: { ...state.stats, lastTypedConsolidationAt: Date.now() },
      })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
        if (input.payload.capture?.status === "error") done.resolve(input.payload)
      })
      const file = MemoryPaths.files(t.root).project
      const faulty: MemoryPorts.ModelPort = {
        resolve: () => Effect.succeed({ handle: {} }),
        run: async ({ system }) => {
          if (system === typedPrompt) {
            await rm(file)
            await mkdir(file)
            return {
              text: '{"operations":[{"op":"upsert_project_fact","key":"broken","value":"value"}],"skipped":[]}',
              usage: USAGE,
            }
          }
          return { text: "{}", usage: USAGE }
        },
      }
      const service = MemoryService.make()
      service.setIdleSettle(1)

      await Effect.runPromise(
        MemoryTurn.close({
          root: t.root,
          sessionID: "ses_effect",
          reason: "completed",
          session: session(view()),
          model: faulty,
          admit: (work) => work,
        }).pipe(Effect.provideService(MemoryService.Service, service)),
      )
      await done.promise

      const captures = events.flatMap((item) => (item.capture ? [item.capture] : []))
      const saved = await MemoryReport.list(t.root, "ses_effect")
      expect(captures.map((item) => item.status)).toEqual(["checking", "error"])
      expect(saved.at(-1)?.status).toBe("error")
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("deferred idle flush keeps a running capture's pending entry while it waits for the session lock", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    const finished = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      await MemoryFiles.writeSession(t.root, {
        sessionID: "ses_effect",
        summary: "Previous digest.",
        max: MemorySchema.maxStoredDigestSummary,
        time: Date.now(),
      })
      const state = await MemoryFiles.readState(t.root)
      await MemoryFiles.writeState(t.root, {
        ...state,
        stats: { ...state.stats, lastTypedConsolidationAt: Date.now() },
      })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
        if (input.payload.capture?.messageID === "msg_assistant" && input.payload.capture.status === "done")
          finished.resolve()
      })
      const service = MemoryService.make()
      service.setIdleSettle(50)

      // The first close is interval-throttled and schedules the deferred flush.
      await Effect.runPromise(
        MemoryTurn.close({
          root: t.root,
          sessionID: "ses_effect",
          reason: "completed",
          session: session(view()),
          model: model({ digest: "{}", typed: '{"operations":[],"skipped":[]}' }),
          admit: (work) => work,
        }).pipe(Effect.provideService(MemoryService.Service, service)),
      )
      // Another capture of the same session holds the lock with its own pending entry.
      const holder = Effect.runFork(
        service.turnLock("ses_effect").withPermits(1)(Effect.promise(() => release.promise)),
      )
      MemoryReport.begin({ root: t.root, sessionID: "ses_effect", messageID: "msg_held" })
      await new Promise((resolve) => setTimeout(resolve, 300))

      // The flush timer has fired and waits for the lock; the holder's entry must still be there.
      await MemoryReport.fail({ sessionID: "ses_effect", error: "holder failed" })
      const failed = events.flatMap((item) => (item.capture?.status === "error" ? [item.capture.messageID] : []))
      expect(failed).toEqual(["msg_held"])

      release.resolve()
      await Effect.runPromise(Fiber.await(holder))
      service.dropLock("ses_effect")
      await finished.promise
    } finally {
      release.resolve()
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("digest-only capture publishes no capture outcome", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      const state = await MemoryFiles.readState(t.root)
      await MemoryFiles.writeState(t.root, {
        ...state,
        stats: { ...state.stats, lastTypedConsolidationAt: Date.now() },
      })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })

      await run({
        root: t.root,
        session: session(view()),
        model: model({ digest: '{"topic":"repo","summary":"Digest only."}', typed: "{}" }),
      })

      expect(events.every((item) => item.capture === undefined)).toBe(true)
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("abort after checking publishes a live-only cancelled outcome", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      const aborting: MemoryPorts.ModelPort = {
        resolve: () => Effect.succeed({ handle: {} }),
        run: async ({ system }) => {
          if (system === typedPrompt) MemoryTimers.clear(t.root)
          return { text: "{}", usage: USAGE }
        },
      }

      const result = await run({ root: t.root, session: session(view()), model: aborting })

      const capture = events.find((item) => item.capture?.status === "cancelled")?.capture
      expect(result).toMatchObject({ skipped: true, reason: "cancelled" })
      expect(capture).toMatchObject({ status: "cancelled", messageID: "msg_assistant" })
      expect(await MemoryReport.list(t.root, "ses_effect")).toEqual([])
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("turn-close persists an accepted typed value beyond the 240-character preview", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      const value = `${"automatic detail ".repeat(17)}\n  TURN_CLOSE_TAIL ::  after delimiter  `

      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo setup","summary":"Explored repo setup commands. Next: verify memory tests."}',
          typed: JSON.stringify({
            operations: [{ op: "upsert_project_fact", key: "long_auto_fact", value }],
            skipped: [],
          }),
        }),
      })
      const source = await MemoryFiles.readSource(t.root, "project.md")

      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      expect(source.split("\n")).toContain(
        `- long_auto_fact :: ${"automatic detail ".repeat(17)}TURN_CLOSE_TAIL :: after delimiter`,
      )
    } finally {
      await t.done()
    }
  })

  test("turn-close accepts and fully stores a typed value of exactly 2000 characters", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      const prefix = "automaticdetail".repeat(80)
      const tail = "\n  EXACT_2000_TAIL :: after delimiter"
      const fill = "x".repeat(2_000 - prefix.length - tail.length)
      const value = `${prefix}${fill}${tail}`

      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo setup","summary":"Explored repo setup commands. Next: verify memory tests."}',
          typed: JSON.stringify({
            operations: [{ op: "upsert_project_fact", key: "exact_limit_fact", value }],
            skipped: [],
          }),
        }),
      })
      const source = await MemoryFiles.readSource(t.root, "project.md")

      expect(value).toHaveLength(2_000)
      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      expect(source.split("\n")).toContain(`- exact_limit_fact :: ${prefix}${fill} EXACT_2000_TAIL :: after delimiter`)
    } finally {
      await t.done()
    }
  })

  test("turn-close does not write a typed value over the 2000-character capture limit", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      const before = await MemoryFiles.readSource(t.root, "project.md")
      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo setup","summary":"Explored repo setup commands. Next: verify memory tests."}',
          typed: JSON.stringify({
            operations: [{ op: "upsert_project_fact", key: "overlong_fact", value: "x".repeat(2_001) }],
            skipped: [],
          }),
        }),
      })
      const after = await MemoryFiles.readSource(t.root, "project.md")

      expect(result).toMatchObject({ skipped: false, operationCount: 0 })
      expect(after).toBe(before)
    } finally {
      await t.done()
    }
  })

  test("typed timeout preserves digest progress without advancing the typed clock", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    const logs: string[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryLog.setWarn((message, meta) => logs.push(`${message}:${meta?.reason}:${meta?.detail}`))
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })

      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo setup","summary":"Explored repo setup commands. Next step: verify memory tests."}',
          typed: "{}",
          fail: new DOMException("memory model timed out", "TimeoutError"),
        }),
      })

      expect(result).toMatchObject({ skipped: false, operationCount: 0 })
      const state = await MemoryFiles.readState(t.root)
      expect(state.stats.lastTypedConsolidationAt).toBeNull()
      expect(state.stats.lastSessionSavedAt).toEqual(expect.any(Number))
      expect(state.stats.lastConsolidatedMessageID).toBe("msg_assistant")
      expect(events.find((item) => item.state === "error")?.reason).toBe("transient")
      expect(logs).toEqual(["memory capture transient failure:transient:memory model timed out"])

      const calls: string[] = []
      const retry = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: "{}",
          typed: '{"operations":[],"skipped":[]}',
          onRun: (system) => calls.push(system),
        }),
        bypassInterval: true,
      })
      expect(retry).toMatchObject({ skipped: true, reason: "no_new_content" })
      expect(calls).toEqual([])

      const next = await run({
        root: t.root,
        session: session(
          view({
            assistant: "Use bun install, then run the package tests and typecheck.",
            lastAssistantID: "msg_assistant_next",
          }),
        ),
        model: model({
          digest: "{}",
          typed: '{"operations":[],"skipped":[]}',
          onRun: (system) => calls.push(system),
        }),
      })
      expect(next).toMatchObject({ skipped: false, operationCount: 0 })
      expect(calls).toEqual([typedPrompt])
      const updated = await MemoryFiles.readState(t.root)
      expect(updated.stats.lastTypedConsolidationAt).toEqual(expect.any(Number))
      expect(updated.stats.lastConsolidatedMessageID).toBe("msg_assistant_next")
    } finally {
      MemoryLog.setWarn(() => {})
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("fallback commit preserves metrics from the prior successful typed consolidation", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      const first = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo setup","summary":"Explored repo setup."}',
          typed:
            '{"operations":[{"op":"upsert_environment_fact","section":"Commands","key":"test_cmd","value":"bun test"}],"skipped":[]}',
        }),
      })
      expect(first).toMatchObject({ skipped: false, operationCount: 1 })
      const initial = await MemoryFiles.readState(t.root)
      expect(initial.stats.lastOperationCount).toBe(1)
      expect(initial.stats.lastTypedConsolidationAt).toEqual(expect.any(Number))

      const second = await run({
        root: t.root,
        session: session(
          view({
            assistant: "Investigated a timeout edge case.",
            lastAssistantID: "msg_assistant_timeout",
          }),
        ),
        model: model({
          digest: '{"topic":"investigation","summary":"Investigated timeouts."}',
          typed: "{}",
          fail: new DOMException("memory model timed out", "TimeoutError"),
        }),
        bypassInterval: true,
      })
      expect(second).toMatchObject({ skipped: false, operationCount: 0 })
      const preserved = await MemoryFiles.readState(t.root)
      expect(preserved.stats.lastOperationCount).toBe(1)
      expect(preserved.stats.lastTypedConsolidationAt).toBe(initial.stats.lastTypedConsolidationAt)
      expect(preserved.stats.lastConsolidatedMessageID).toBe("msg_assistant_timeout")
    } finally {
      await t.done()
    }
  })

  test("turn-close skips a secret-like op and applies the rest of the batch", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })

      const secret = "sk-abcdefghijklmnopqrstuvwxyz123456"
      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo","summary":"Explored repo setup. Next: verify."}',
          typed:
            '{"operations":[' +
            `{"op":"upsert_environment_fact","section":"Commands","key":"api_key=${secret}","value":"Never save this."},` +
            '{"op":"upsert_environment_fact","section":"Commands","key":"cli_tests","value":"Run bun test ./test."}' +
            '],"skipped":[]}',
        }),
      })

      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      const shown = await KiloMemory.show({ root: t.root })
      expect(shown.sources.environment).toContain("cli_tests")
      expect(shown.sources.environment).not.toContain(secret)
      const detail = events.find((item) => item.detail?.type === "saved")?.detail
      expect(detail?.message).toContain("environment.md:cli_tests")
      expect(detail?.message).not.toContain(secret)
      expect(detail?.sources).toEqual(["environment.md:cli_tests"])
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("turn-close redacts model digest text before truncating at the session boundary", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      const secret = "sk-" + "a".repeat(40)
      // Positioned so truncate-then-redact would leave only the first 20 chars, below the regex minimum.
      const summary = "x".repeat(MemorySchema.maxStoredDigestSummary - 20) + secret
      await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: JSON.stringify({ topic: "repo", summary }),
          typed: '{"operations":[],"skipped":[]}',
        }),
      })

      const saved = await MemoryFiles.readSession(t.root, {
        sessionID: "ses_effect",
        max: MemorySchema.maxStoredDigestSummary,
      })
      expect(saved?.summary).toContain("[redacted]")
      expect(saved?.summary).not.toContain(secret)
      expect(saved?.summary).not.toContain(secret.slice(0, 20))
    } finally {
      await t.done()
    }
  })

  test("turn-close rejects self-referential content while applying safe operations", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo","summary":"Explored repo setup. Next: verify."}',
          typed:
            '{"operations":[' +
            '{"op":"upsert_project_fact","key":"gate_check","value":"The password=hunter2 flow was investigated."},' +
            '{"op":"upsert_environment_fact","section":"Commands","key":"cli_tests","value":"Run bun test ./test."}' +
            '],"skipped":[]}',
        }),
      })

      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      const shown = await KiloMemory.show({ root: t.root })
      expect(shown.sources.project).not.toContain("gate_check")
    } finally {
      await t.done()
    }
  })

  test("turn-close supersedes an existing fact via an exact-key upsert", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      await KiloMemory.apply({
        root: t.root,
        ops: [
          { action: "add", file: "project.md", section: "Facts", key: "deploy_target", text: "Deploy to staging." },
        ],
      })

      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo","summary":"Explored repo setup. Next: verify."}',
          typed:
            '{"operations":[{"op":"upsert_project_fact","key":"deploy_target","value":"Deploy to production now."}],"skipped":[]}',
        }),
      })

      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      const shown = await KiloMemory.show({ root: t.root })
      expect(shown.sources.project).toContain("Deploy to production now.")
      expect(shown.sources.project).not.toContain("Deploy to staging.")
    } finally {
      await t.done()
    }
  })

  test("written entries mark only in-place updates", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      const add = {
        action: "add" as const,
        file: "project.md" as const,
        section: "Facts",
        key: "deploy",
        text: "Deploy to staging.",
      }

      const first = await KiloMemory.apply({ root: t.root, ops: [add], trigger: "turn-close" })
      const second = await KiloMemory.apply({
        root: t.root,
        ops: [{ ...add, text: "Deploy to production." }],
        trigger: "turn-close",
      })

      expect(first.written[0]?.updated).toBeUndefined()
      expect(second.written[0]?.updated).toBe(true)
    } finally {
      await t.done()
    }
  })

  test("dedupe rewrites a lexical twin before automatic memory is saved", async () => {
    const t = await tmp()
    const calls: string[] = []
    let decision = 0
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.apply({
        root: t.root,
        ops: [
          {
            action: "add",
            file: "project.md",
            section: "Facts",
            key: "nebula_deploy",
            text: "Deploy the nebula service through the staging gateway.",
          },
        ],
      })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true, dedupe: true } })
      const cost = (system: string) => ({
        totalTokens:
          system === digestPrompt ? 2 : system === typedPrompt ? 4 : system === MemoryTwins.pickPrompt ? 6 : 8,
      })
      const model: MemoryPorts.ModelPort = {
        resolve: () => Effect.succeed({ handle: {} }),
        run: async ({ system }) => {
          calls.push(system)
          if (system === digestPrompt) {
            return { text: '{"topic":"repo","summary":"Explored repo setup."}', usage: cost(system) }
          }
          if (system === typedPrompt) {
            return {
              text: JSON.stringify({
                operations: [
                  {
                    op: "upsert_project_fact",
                    key: "nebula_deploy_rule_one",
                    value: "Nebula endpoint is published using the staging gateway.",
                  },
                  {
                    op: "upsert_project_fact",
                    key: "nebula_deploy_rule_two",
                    value: "Nebula endpoint is published using the staging gateway after review.",
                  },
                ],
                skipped: [],
              }),
              usage: cost(system),
            }
          }
          if (system === MemoryTwins.pickPrompt) return { text: '{"matches":{}}', usage: cost(system) }
          if (system === MemoryTwins.decidePrompt) {
            const value =
              decision++ === 0
                ? "Deploy the nebula service through the staging gateway after validation."
                : "Deploy the nebula service through the staging gateway after validation and review."
            return {
              text: JSON.stringify({
                records: { nebula_deploy: "same" },
                action: "rewrite",
                key: "nebula_deploy",
                value,
              }),
              usage: cost(system),
            }
          }
          return { text: "{}", usage: cost(system) }
        },
      }

      const result = await run({ root: t.root, session: session(view()), model })
      const shown = await KiloMemory.show({ root: t.root })

      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      expect(result).toHaveProperty("tokens", 28)
      expect(shown.sources.project).toContain(
        "- nebula_deploy :: Deploy the nebula service through the staging gateway after validation and review.",
      )
      expect(shown.sources.project).not.toContain("nebula_deploy_rule_one")
      expect(shown.sources.project).not.toContain("nebula_deploy_rule_two")
      expect(MemoryMarkdown.parse(shown.sources.project)).toHaveLength(1)
      expect(calls).toHaveLength(5)
      expect(calls.filter((system) => system === digestPrompt)).toHaveLength(1)
      expect(calls.filter((system) => system === typedPrompt)).toHaveLength(1)
      expect(calls.filter((system) => system === MemoryTwins.pickPrompt)).toHaveLength(1)
      expect(calls.filter((system) => system === MemoryTwins.decidePrompt)).toHaveLength(2)
    } finally {
      await t.done()
    }
  })

  test("dedupe skip reaches the capture status without changing the existing line", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    const calls: string[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.apply({
        root: t.root,
        ops: [
          {
            action: "add",
            file: "project.md",
            section: "Facts",
            key: "nebula_deploy",
            text: "Deploy the nebula service through the staging gateway.",
          },
        ],
      })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true, dedupe: true } })
      const before = await MemoryFiles.readSource(t.root, "project.md")
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      const model: MemoryPorts.ModelPort = {
        resolve: () => Effect.succeed({ handle: {} }),
        run: async ({ system }) => {
          calls.push(system)
          if (system === digestPrompt)
            return { text: '{"topic":"repo","summary":"Explored repo setup."}', usage: USAGE }
          if (system === typedPrompt) {
            return {
              text: JSON.stringify({
                operations: [
                  {
                    op: "upsert_project_fact",
                    key: "nebula_deploy_rule",
                    value: "Nebula endpoint is published using the staging gateway.",
                  },
                ],
                skipped: [],
              }),
              usage: USAGE,
            }
          }
          if (system === MemoryTwins.pickPrompt) return { text: '{"matches":{}}', usage: USAGE }
          if (system === MemoryTwins.decidePrompt) {
            return {
              text: JSON.stringify({ records: { nebula_deploy: "same" }, action: "skip", key: "nebula_deploy" }),
              usage: USAGE,
            }
          }
          return { text: "{}", usage: USAGE }
        },
      }

      const result = await run({ root: t.root, session: session(view()), model })
      const after = await MemoryFiles.readSource(t.root, "project.md")
      const detail = events.find((item) => item.detail?.type === "skipped")?.detail

      expect(result).toMatchObject({ skipped: false, operationCount: 0 })
      expect(after).toBe(before)
      expect(detail).toMatchObject({ type: "skipped", skippedCount: 1 })
      expect(calls.filter((system) => system === MemoryTwins.decidePrompt)).toHaveLength(1)
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("second duplicate filtering rejects a merged rewrite without changing the line", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    const calls: string[] = []
    const merged = "Config preference scope/write behavior was investigated."
    expect(MemoryOperations.reject({ text: merged })).toMatchObject({ reason: "self_referential" })
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.apply({
        root: t.root,
        ops: [
          {
            action: "add",
            file: "project.md",
            section: "Facts",
            key: "nebula_deploy",
            text: "Deploy the nebula service through the staging gateway.",
          },
        ],
      })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true, dedupe: true } })
      const before = await MemoryFiles.readSource(t.root, "project.md")
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      const model: MemoryPorts.ModelPort = {
        resolve: () => Effect.succeed({ handle: {} }),
        run: async ({ system }) => {
          calls.push(system)
          if (system === digestPrompt)
            return { text: '{"topic":"repo","summary":"Explored repo setup."}', usage: USAGE }
          if (system === typedPrompt) {
            return {
              text: JSON.stringify({
                operations: [
                  {
                    op: "upsert_project_fact",
                    key: "nebula_deploy_rule",
                    value: "Nebula endpoint is published using the staging gateway.",
                  },
                ],
                skipped: [],
              }),
              usage: USAGE,
            }
          }
          if (system === MemoryTwins.pickPrompt) return { text: '{"matches":{}}', usage: USAGE }
          if (system === MemoryTwins.decidePrompt) {
            return {
              text: JSON.stringify({
                records: { nebula_deploy: "same" },
                action: "rewrite",
                key: "nebula_deploy",
                value: merged,
              }),
              usage: USAGE,
            }
          }
          return { text: "{}", usage: USAGE }
        },
      }

      const result = await run({ root: t.root, session: session(view()), model })
      const after = await MemoryFiles.readSource(t.root, "project.md")
      const detail = events.find((item) => item.detail?.type === "skipped")?.detail

      expect(result).toMatchObject({ skipped: false, operationCount: 0 })
      expect(after).toBe(before)
      expect(detail).toMatchObject({ type: "skipped", skippedCount: 1 })
      expect(calls.filter((system) => system === MemoryTwins.decidePrompt)).toHaveLength(1)
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("dedupe disabled does not call the dedupe model steps", async () => {
    const t = await tmp()
    const calls: string[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.apply({
        root: t.root,
        ops: [
          {
            action: "add",
            file: "project.md",
            section: "Facts",
            key: "nebula_deploy",
            text: "Deploy the nebula service through the staging gateway.",
          },
        ],
      })
      const model: MemoryPorts.ModelPort = {
        resolve: () => Effect.succeed({ handle: {} }),
        run: async ({ system }) => {
          calls.push(system)
          if (system === digestPrompt) return { text: "{}", usage: USAGE }
          if (system === typedPrompt) {
            return {
              text: JSON.stringify({
                operations: [
                  {
                    op: "upsert_project_fact",
                    key: "nebula_deploy_rule",
                    value: "Nebula endpoint is published using the staging gateway.",
                  },
                ],
                skipped: [],
              }),
              usage: USAGE,
            }
          }
          return { text: "{}", usage: USAGE }
        },
      }

      const result = await run({ root: t.root, session: session(view()), model })
      const shown = await KiloMemory.show({ root: t.root })

      expect(calls).not.toContain(MemoryTwins.pickPrompt)
      expect(calls).not.toContain(MemoryTwins.decidePrompt)
      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      expect(shown.sources.project).toContain("nebula_deploy_rule")
    } finally {
      await t.done()
    }
  })

  test("turn-close append_correction and upsert rewrite their existing constraints in place", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      await KiloMemory.apply({
        root: t.root,
        ops: [
          {
            action: "add",
            file: "project.md",
            section: "Constraints",
            key: "worktree.update_from_saved_base",
            text: "Update worktrees from the saved base with merge.",
          },
          { action: "add", file: "project.md", section: "Constraints", key: "deploy_rule", text: "Deploy anywhere." },
        ],
      })

      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo","summary":"Explored repo setup. Next: verify."}',
          typed: JSON.stringify({
            operations: [
              {
                op: "append_correction",
                key: "worktree.update_from_saved_base",
                value: "Update worktrees from the saved base with rebase only.",
              },
              { op: "upsert_project_fact", key: "deploy_rule", value: "Deploy only from main." },
            ],
            skipped: [],
          }),
        }),
      })

      expect(result).toMatchObject({ skipped: false, operationCount: 2 })
      const shown = await KiloMemory.show({ root: t.root })
      const records = MemoryMarkdown.parse(shown.sources.project)
      expect(records).toHaveLength(2)
      expect(records).toContainEqual({
        section: "Constraints",
        key: "worktree.update_from_saved_base",
        text: "Update worktrees from the saved base with rebase only.",
      })
      expect(records).toContainEqual({ section: "Constraints", key: "deploy_rule", text: "Deploy only from main." })
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
    } finally {
      await t.done()
    }
  })

  test("turn-close notice names the file a routed rewrite changed and leaves out dropped writes", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      await KiloMemory.apply({
        root: t.root,
        ops: [
          { action: "add", file: "environment.md", section: "Commands", key: "test_command", text: "bun test" },
          { action: "add", file: "project.md", section: "Facts", key: "twin", text: "Fact twin." },
          { action: "add", file: "project.md", section: "Constraints", key: "twin", text: "Constraint twin." },
        ],
      })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })

      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo","summary":"Explored repo setup. Next: verify."}',
          typed: JSON.stringify({
            operations: [
              { op: "upsert_project_fact", key: "test_command", value: "bun test from packages/opencode" },
              { op: "upsert_project_fact", key: "twin", value: "Ambiguous rewrite." },
            ],
            skipped: [],
          }),
        }),
      })

      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      const shown = await KiloMemory.show({ root: t.root })
      expect(shown.sources.environment).toContain("- test_command :: bun test from packages/opencode")
      const details = events.flatMap((item) => (item.detail?.type === "saved" ? [item.detail] : []))
      expect(details.length).toBeGreaterThan(0)
      for (const detail of details) {
        expect(detail.sources).toEqual(["environment.md:test_command"])
        expect(detail.message).not.toContain("twin")
      }
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })

  test("turn-close defers auto-removes — hard removes stay explicit-only", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      await KiloMemory.apply({
        root: t.root,
        ops: [
          { action: "add", file: "project.md", section: "Facts", key: "wrong_fact", text: "The old API base is v1." },
          { action: "add", file: "project.md", section: "Facts", key: "keep_fact", text: "Keep this durable fact." },
        ],
      })

      // Model emits an exact-key remove and a fuzzy remove. V0 keeps hard removes explicit-only, so
      // auto-capture applies neither — a model spuriously removing a still-valid fact cannot delete it.
      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo","summary":"Explored repo setup. Next: verify."}',
          typed:
            '{"operations":[{"op":"remove_memory","query":"wrong_fact"},{"op":"remove_memory","query":"some paraphrase that matches nothing"}],"skipped":[]}',
        }),
      })

      expect(result).toMatchObject({ operationCount: 0 })
      const shown = await KiloMemory.show({ root: t.root })
      expect(shown.sources.project).toContain("wrong_fact")
      expect(shown.sources.project).toContain("keep_fact")
    } finally {
      await t.done()
    }
  })

  test("recall echo still runs typed capture for a short lookup", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      let runs = 0
      const result = await run({
        root: t.root,
        session: session(
          view({
            user: "What is the repo test rule?",
            assistant: "Use package-level tests.",
            recalledMemory: true,
            diffs: [],
          }),
        ),
        model: model({
          digest: '{"topic":"x","summary":"should not be digested under echo"}',
          typed:
            '{"operations":[{"op":"upsert_environment_fact","section":"Commands","key":"package_tests","value":"Run package-level tests."}],"skipped":[]}',
          onRun: () => runs++,
        }),
      })

      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      expect(runs).toBe(1) // typed ran; digest did not
      const shown = await KiloMemory.show({ root: t.root })
      expect(shown.sources.environment).toContain("package_tests")
    } finally {
      await t.done()
    }
  })

  test("small file edit with recalled memory still records digest (edit defeats echo, any file type)", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      let runs = 0
      const result = await run({
        root: t.root,
        session: session(
          view({
            assistant: "Fixed the parser.",
            recalledMemory: true,
            diffs: [{ file: "src/parser", additions: 4, deletions: 0 }],
          }),
        ),
        model: model({
          digest: '{"topic":"parser","summary":"Fixed the parser in src/parser."}',
          typed: '{"operations":[],"skipped":[]}',
          onRun: (system) => {
            if (system === digestPrompt) runs++
          },
        }),
      })

      expect(result).toMatchObject({ skipped: false })
      expect(runs).toBe(1)
      const saved = await MemoryFiles.readSession(t.root, { sessionID: "ses_effect", max: 480 })
      expect(saved?.summary).toContain("Fixed the parser")
    } finally {
      await t.done()
    }
  })

  test("interrupted close records a non-LLM fallback digest", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      let runs = 0
      const result = await run({
        root: t.root,
        reason: "interrupted",
        session: session(view()),
        model: model({ digest: "{}", typed: "{}", onRun: () => runs++ }),
      })

      expect(result).toMatchObject({ skipped: true })
      expect(runs).toBe(0) // zero model cost
      const saved = await MemoryFiles.readSession(t.root, { sessionID: "ses_effect", max: 480 })
      const file = (await readdir(MemoryPaths.files(t.root).sessions))[0]!
      const raw = await Bun.file(path.join(MemoryPaths.files(t.root).sessions, file)).text()
      expect(saved?.fallback).toBe(true)
      expect(raw).toContain("Fallback: true")
    } finally {
      await t.done()
    }
  })

  test("old fallback digest is replaced by a completed LLM digest inside the old interval", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      await run({
        root: t.root,
        reason: "interrupted",
        session: session(view()),
        model: model({ digest: "{}", typed: "{}" }),
      })
      const prior = await MemoryFiles.readSession(t.root, { sessionID: "ses_effect", max: 480 })
      expect(prior?.fallback).toBe(true)
      if (!prior) throw new Error("expected fallback session digest")
      await MemoryFiles.writeSession(t.root, {
        sessionID: "ses_effect",
        summary: prior.summary,
        max: MemorySchema.maxStoredDigestSummary,
        time: Date.now() - 61_000,
        fallback: true,
      })

      let runs = 0
      await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo setup","summary":"Completed repo setup investigation. Next: verify package tests."}',
          typed: '{"operations":[],"skipped":[]}',
          onRun: (system) => {
            if (system === digestPrompt) runs++
          },
        }),
      })

      const saved = await MemoryFiles.readSession(t.root, { sessionID: "ses_effect", max: 480 })
      const file = (await readdir(MemoryPaths.files(t.root).sessions))[0]!
      const raw = await Bun.file(path.join(MemoryPaths.files(t.root).sessions, file)).text()
      expect(runs).toBeGreaterThan(0)
      expect(saved?.fallback).toBe(false)
      expect(saved?.summary).toContain("Completed repo setup investigation")
      expect(raw).not.toContain("Fallback: true")
    } finally {
      await t.done()
    }
  })

  test("fresh fallback digest waits before retrying the digest model", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      await run({
        root: t.root,
        reason: "interrupted",
        session: session(view()),
        model: model({ digest: "{}", typed: "{}" }),
      })

      let runs = 0
      await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"repo setup","summary":"Completed repo setup investigation. Next: verify package tests."}',
          typed: '{"operations":[],"skipped":[]}',
          onRun: (system) => {
            if (system === digestPrompt) runs++
          },
        }),
      })

      const saved = await MemoryFiles.readSession(t.root, { sessionID: "ses_effect", max: 480 })
      expect(runs).toBe(0)
      expect(saved?.fallback).toBe(true)
    } finally {
      await t.done()
    }
  })

  test("template echo digest output falls back", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"","summary":"User: test Result: echoed transcript template"}',
          typed: '{"operations":[],"skipped":[]}',
        }),
      })

      const saved = await MemoryFiles.readSession(t.root, { sessionID: "ses_effect", max: 480 })
      expect(saved?.fallback).toBe(true)
    } finally {
      await t.done()
    }
  })

  test("empty digest output falls back", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"","summary":""}',
          typed: '{"operations":[],"skipped":[]}',
        }),
      })

      const saved = await MemoryFiles.readSession(t.root, { sessionID: "ses_effect", max: 480 })
      expect(saved?.fallback).toBe(true)
      expect(saved?.summary).toContain("User:")
    } finally {
      await t.done()
    }
  })

  test("trivial non-durable turn skips without writing a session digest", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      const state = await MemoryFiles.readState(t.root)
      await MemoryFiles.writeState(t.root, {
        ...state,
        stats: { ...state.stats, lastTypedConsolidationAt: Date.now() + state.capture.minIntervalMs },
      })

      const result = await run({
        root: t.root,
        session: session(view({ user: "test", assistant: "ok" })),
        model: model({ digest: "{}", typed: "{}" }),
      })

      const saved = await MemoryFiles.readSession(t.root, { sessionID: "ses_effect", max: 480 })
      expect(result).toMatchObject({ skipped: true, reason: "trivial" })
      expect(saved).toBeUndefined()
    } finally {
      await t.done()
    }
  })

  test("fallback prior is not blended into fallback text or digest evidence", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      await KiloMemory.recordSession({
        root: t.root,
        sessionID: "ses_effect",
        summary: "Prior fallback stub should not survive.",
        time: Date.now() - 61_000,
        fallback: true,
      })

      let seen = ""
      const recording: MemoryPorts.ModelPort = {
        resolve: () => Effect.succeed({ handle: {} }),
        run: async ({ system, prompt }) => {
          if (system === digestPrompt) seen = prompt
          return {
            text: system === digestPrompt ? "not json" : '{"operations":[],"skipped":[]}',
            usage: USAGE,
          }
        },
      }
      await run({
        root: t.root,
        session: session(
          view({
            user: "continue after the prior fallback digest",
            assistant: "The completed turn has enough substance to trigger a digest parse fallback.",
          }),
        ),
        model: recording,
      })
      const fallback = await MemoryFiles.readSession(t.root, { sessionID: "ses_effect", max: 480 })
      expect(fallback?.summary).not.toContain("Prior fallback stub")
      expect(fallback?.summary).toContain("trigger a digest parse fallback")
      expect(seen).not.toContain("## previous_digest")
      expect(seen).not.toContain("Prior fallback stub")
    } finally {
      await t.done()
    }
  })

  test("auto-consolidate off skips digest and typed model writes", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: false } })

      let runs = 0
      const result = await run({
        root: t.root,
        session: session(view()),
        model: model({
          digest: '{"topic":"x","summary":"should not be saved"}',
          typed: '{"operations":[{"op":"upsert_environment_fact","key":"nope","value":"x"}],"skipped":[]}',
          onRun: () => runs++,
        }),
      })

      expect(result).toMatchObject({ skipped: true })
      expect(runs).toBe(0)
      const shown = await KiloMemory.show({ root: t.root })
      expect(shown.sources.environment).not.toContain("nope")
    } finally {
      await t.done()
    }
  })

  test("configured memory model fallback still captures memory", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      await run({
        root: t.root,
        session: session(view()),
        memoryModel: "test/missing-memory-model",
        model: model({
          digest: '{"topic":"repo","summary":"Explored repo setup. Next: verify."}',
          typed: '{"operations":[],"skipped":[]}',
          fallback: "model unavailable",
        }),
      })

      const saved = await MemoryFiles.readSession(t.root, { sessionID: "ses_effect", max: 480 })
      expect(saved?.summary).toContain("Explored repo setup")
    } finally {
      await t.done()
    }
  })

  test("no turn to capture is skipped", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      const result = await run({
        root: t.root,
        session: session(undefined),
        model: model({ digest: "{}", typed: "{}" }),
      })
      expect(result).toMatchObject({ skipped: true, reason: "no_turn" })
    } finally {
      await t.done()
    }
  })

  test("typed evidence leads with dedup context so tail truncation keeps it", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })
      await KiloMemory.apply({
        root: t.root,
        ops: [
          { action: "add", file: "project.md", section: "Facts", key: "deploy_target", text: "Deploy to staging." },
        ],
      })

      // P1.7: existing_memory / recent_memory_digests must precede latest_assistant so cap() sheds the
      // transcript bulk first and the model keeps the context that prevents re-saving duplicates.
      let typedSeen = ""
      const recording: MemoryPorts.ModelPort = {
        resolve: () => Effect.succeed({ handle: {} }),
        run: async ({ system, prompt }) => {
          if (system === typedPrompt) typedSeen = prompt
          return {
            text:
              system === digestPrompt
                ? '{"topic":"repo","summary":"Explored repo setup. Next: verify."}'
                : '{"operations":[],"skipped":[]}',
            usage: USAGE,
          }
        },
      }
      await run({ root: t.root, session: session(view()), model: recording })

      const existing = typedSeen.indexOf("## existing_memory")
      const assistant = typedSeen.indexOf("## latest_assistant")
      expect(existing).toBeGreaterThanOrEqual(0)
      expect(assistant).toBeGreaterThanOrEqual(0)
      expect(existing).toBeLessThan(assistant)
      expect(typedSeen).toContain("deploy_target")
    } finally {
      await t.done()
    }
  })

  test("provenance suppressor is skipped when the turn actually edits AGENTS.md", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      await KiloMemory.configure({ root: t.root, settings: { autoConsolidate: true } })

      // Assistant text names AGENTS.md 4+ times (would trip the provenance suppressor), but the diff
      // shows AGENTS.md was actually edited — real work on the file, so typed capture must still run.
      const assistant = [
        "Updated AGENTS.md to document the test rule.",
        "AGENTS.md now says to run package tests.",
        "The AGENTS.md change lives in the root AGENTS.md file.",
      ].join(" ")
      const result = await run({
        root: t.root,
        session: session(
          view({ assistant, diffs: [{ file: "AGENTS.md", status: "modified", additions: 6, deletions: 1 }] }),
        ),
        model: model({
          digest: '{"topic":"docs","summary":"Edited AGENTS.md. Next: verify."}',
          typed:
            '{"operations":[{"op":"upsert_project_fact","key":"agents_rule","value":"Root AGENTS.md documents running package tests."}],"skipped":[]}',
        }),
      })

      expect(result).toMatchObject({ skipped: false, operationCount: 1 })
      const shown = await KiloMemory.show({ root: t.root })
      expect(shown.sources.project).toContain("agents_rule")
    } finally {
      await t.done()
    }
  })
})

describe("MemoryService digest-only commit", () => {
  test("a digest-only commit leaves the typed-interval clock untouched", async () => {
    const t = await tmp()
    try {
      await KiloMemory.enable({ root: t.root })
      const svc = MemoryService.make()
      const commit = (over: Partial<Parameters<typeof svc.commit>[0]>) =>
        Effect.runPromise(
          svc.commit({
            root: t.root,
            now: 9000,
            messageID: "m",
            tokens: 0,
            count: 0,
            digest: true,
            typed: false,
            skipped: [],
            ...over,
          }),
        )

      // P1.8: digest-only commit must not advance lastTypedConsolidationAt (shared across sessions).
      await commit({})
      const afterDigest = await MemoryFiles.readState(t.root)
      expect(afterDigest.stats.lastTypedConsolidationAt).toBeNull()
      expect(afterDigest.stats.lastSessionSavedAt).toBe(9000)

      // A typed attempt does advance it.
      await commit({ now: 9500, digest: false, typed: true })
      const afterTyped = await MemoryFiles.readState(t.root)
      expect(afterTyped.stats.lastTypedConsolidationAt).toBe(9500)
      expect(afterTyped.stats.lastSessionSavedAt).toBe(9000)
    } finally {
      await t.done()
    }
  })
})

describe("MemoryService recordRecall", () => {
  test("records the last active recall and publishes its persisted status", async () => {
    const t = await tmp()
    const events: MemoryEvents.Status[] = []
    try {
      await KiloMemory.enable({ root: t.root })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      const svc = MemoryService.make()
      await Effect.runPromise(svc.recordRecall({ root: t.root, sessionID: "ses_recall", now: 4242, count: 3 }))
      const state = await MemoryFiles.readState(t.root)
      expect(state.stats.lastRecallAt).toBe(4242)
      expect(state.stats.lastRecallCount).toBe(3)
      expect(state.stats.lastRecallSessionID).toBe("ses_recall")
      expect(events).toContainEqual(
        expect.objectContaining({
          sessionID: "ses_recall",
          state: "injecting",
          detail: expect.objectContaining({ type: "recalled", message: "Memory recalled · 3 items" }),
        }),
      )
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })
})

describe("MemoryService state events", () => {
  test("publishes status after enabling, configuring, and disabling memory", async () => {
    const t = await tmp()
    const events: { event?: MemoryEvents.Event; payload: MemoryEvents.Status }[] = []
    try {
      MemoryEvents.setSink((input) => {
        events.push(input)
      })
      const svc = MemoryService.make()
      await Effect.runPromise(svc.enable({ root: t.root }))
      await Effect.runPromise(svc.configure({ root: t.root, settings: { verbose: true } }))
      await Effect.runPromise(svc.disable({ root: t.root }))

      expect(events).toEqual([
        expect.objectContaining({
          event: "status",
          payload: expect.objectContaining({ directory: t.root, enabled: true, state: "idle" }),
        }),
        expect.objectContaining({
          event: "status",
          payload: expect.objectContaining({ directory: t.root, enabled: true, state: "idle" }),
        }),
        expect.objectContaining({
          event: "status",
          payload: expect.objectContaining({ directory: t.root, enabled: false, state: "idle" }),
        }),
      ])
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })
})

describe("MemoryService turn-lock ref-counting", () => {
  test("keeps one semaphore per session until the last holder drops", () => {
    const svc = MemoryService.make()
    const a = svc.turnLock("ses_lock")
    const b = svc.turnLock("ses_lock")
    expect(b).toBe(a) // a queued close() shares the same semaphore as the holder it waits on
    svc.dropLock("ses_lock") // first holder settles; second is still queued/holding
    const c = svc.turnLock("ses_lock")
    expect(c).toBe(a) // a later close() must not get a fresh semaphore while a holder remains
    svc.dropLock("ses_lock")
    svc.dropLock("ses_lock") // last holder leaves → entry dropped
    const fresh = svc.turnLock("ses_lock")
    expect(fresh).not.toBe(a) // only now does a new turn get a new semaphore
    svc.dropLock("ses_lock")
  })
})

describe("MemoryTimers signal ref-counting", () => {
  test("shares one controller per root and drops it once the last capture releases", () => {
    const root = "/kilo-memory/ref-count-root"
    const first = MemoryTimers.signal(root)
    const second = MemoryTimers.signal(root)
    expect(second).toBe(first) // concurrent captures share the controller
    MemoryTimers.release(root)
    expect(MemoryTimers.signal(root)).toBe(first) // still alive while one capture remains
    MemoryTimers.release(root)
    MemoryTimers.release(root) // last in-flight capture settles → controller dropped
    const fresh = MemoryTimers.signal(root)
    expect(fresh).not.toBe(first) // next capture gets a new controller, proving cleanup
    MemoryTimers.release(root)
  })
})
