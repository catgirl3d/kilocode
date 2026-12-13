import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { mkdtemp, readdir, rm, utimes } from "fs/promises"
import os from "os"
import path from "path"
import { MemoryReport } from "../src/capture/report"
import { Memory } from "../src/memory"
import { MemoryEvents } from "../src/effect/events"
import { MemoryFiles } from "../src/storage/store"
import { MemoryPaths } from "../src/storage/paths"
import { MemoryFs } from "../src/storage/fs"
import { MemoryLog } from "../src/effect/log"

async function tmp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-memory-report-"))
  return {
    root: path.join(dir, "memory"),
    async done() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

function outcome(input: { sessionID?: string; messageID?: string; at?: number; text?: string }) {
  return MemoryReport.build({
    sessionID: input.sessionID ?? "ses_report",
    messageID: input.messageID ?? "msg_report",
    at: input.at ?? 1,
    status: "done",
    tokens: 4,
    written: [
      { action: "add", file: "project.md", section: "Facts", key: "saved", text: "saved text" },
      { action: "add", file: "project.md", section: "Facts", key: "updated", text: "updated text", updated: true },
    ],
    skipped: input.text ? [{ reason: "duplicate", text: input.text, duplicateOf: "project.md:Facts:saved" }] : [],
  })
}

describe("MemoryReport", () => {
  test("builds saved and updated items and keeps duplicate references", () => {
    const result = outcome({ text: "same record" })

    expect(result.items).toEqual([
      { action: "saved", file: "project.md", section: "Facts", key: "saved", text: "saved text" },
      { action: "updated", file: "project.md", section: "Facts", key: "updated", text: "updated text" },
    ])
    expect(result.skipped).toEqual([
      { reason: "duplicate", text: "same record", duplicateOf: "project.md:Facts:saved" },
    ])
  })

  test("event outcomes restrict item files to memory sources", () => {
    const parse = Schema.decodeUnknownSync(MemoryEvents.Outcome)
    const value = {
      sessionID: "ses_report",
      messageID: "msg_report",
      at: 1,
      status: "done",
      items: [{ action: "saved", file: "outside", section: "Facts", key: "key", text: "text" }],
      skipped: [],
      tokens: 0,
    }

    expect(() => parse(value)).toThrow()
  })

  test("redacts and clips report text, while secret skips have no text", () => {
    const secret = `sk-${"a".repeat(40)}`
    const result = MemoryReport.build({
      sessionID: "ses_report",
      messageID: "msg_report",
      status: "error",
      written: [
        { action: "add", file: "project.md", section: "Facts", key: "fact", text: `${secret} ${"x".repeat(240)}` },
      ],
      skipped: [
        { reason: "secret", text: secret },
        { reason: "unsupported", text: "y".repeat(240) },
      ],
      error: `${secret} ${"z".repeat(240)}`,
      tokens: 0,
    })

    expect(result.items[0]?.text).not.toContain(secret)
    expect(result.items[0]?.text.length).toBeLessThanOrEqual(160)
    expect(result.skipped[0]).toEqual({ reason: "secret" })
    expect(result.skipped[1]?.text).not.toContain("y".repeat(240))
    expect(result.skipped[1]?.text?.length).toBeLessThanOrEqual(160)
    expect(result.error).not.toContain(secret)
    expect(result.error?.length).toBeLessThanOrEqual(160)
  })

  test("round trips outcomes and lets the last message result win", async () => {
    const t = await tmp()
    try {
      const first = outcome({ at: 1 })
      const second = MemoryReport.build({ ...first, at: 2, written: [] })
      const other = outcome({ messageID: "msg_other", at: 3 })

      await MemoryReport.record(t.root, first)
      await MemoryReport.record(t.root, second)
      await MemoryReport.record(t.root, other)

      expect(await MemoryReport.list(t.root, "ses_report")).toEqual([second, other])
    } finally {
      await t.done()
    }
  })

  test("ignores an invalid capture file from another session", async () => {
    const t = await tmp()
    try {
      const other = path.join(MemoryPaths.files(t.root).captures, "other_session.json")
      const raw = "{ invalid json"
      await MemoryFs.write(other, raw)

      await MemoryReport.record(t.root, outcome({}))

      expect(await MemoryFs.read(other)).toBe(raw)
      expect(await MemoryReport.list(t.root, "ses_report")).toHaveLength(1)
    } finally {
      await t.done()
    }
  })

  test("does not parse invalid capture files while below the session limit", async () => {
    const t = await tmp()
    try {
      const captures = MemoryPaths.files(t.root).captures
      const raw = "{ invalid json"
      for (let index = 0; index < 198; index++) {
        await MemoryFs.write(path.join(captures, `invalid_${index}.json`), raw)
      }

      await MemoryReport.record(t.root, outcome({}))

      expect(await readdir(captures)).toHaveLength(199)
      expect(await MemoryFs.read(path.join(captures, "invalid_0.json"))).toBe(raw)
    } finally {
      await t.done()
    }
  })

  test("keeps the newest 200 capture files by mtime without parsing them", async () => {
    const t = await tmp()
    try {
      const captures = MemoryPaths.files(t.root).captures
      const raw = "{ invalid json"
      const base = Date.now() - 1_000_000
      for (let index = 0; index < 201; index++) {
        const file = path.join(captures, `invalid_${index}.json`)
        await MemoryFs.write(file, raw)
        const time = new Date(base + index * 1_000)
        await utimes(file, time, time)
      }

      await MemoryReport.record(t.root, outcome({}))

      const names = await readdir(captures)
      expect(names).toHaveLength(200)
      expect(names).not.toContain("invalid_0.json")
      expect(names).not.toContain("invalid_1.json")
      expect(names).toContain("invalid_200.json")
      expect(await MemoryFs.read(path.join(captures, "invalid_200.json"))).toBe(raw)
    } finally {
      await t.done()
    }
  })

  test("replaces an invalid own capture file with a fresh outcome", async () => {
    const t = await tmp()
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    try {
      const first = outcome({ messageID: "msg_first", at: 1 })
      await MemoryReport.record(t.root, first)
      const [name] = await readdir(MemoryPaths.files(t.root).captures)
      if (!name) throw new Error("expected own capture file")
      await MemoryFs.write(path.join(MemoryPaths.files(t.root).captures, name), "{ invalid json")

      const fresh = outcome({ messageID: "msg_fresh", at: 2 })
      await MemoryReport.record(t.root, fresh)

      expect(await MemoryReport.list(t.root, "ses_report")).toEqual([fresh])
      expect(warnings).toEqual([{ message: "memory capture report unreadable", meta: { err: expect.any(String) } }])
    } finally {
      MemoryLog.setWarn(() => {})
      await t.done()
    }
  })

  test("lists no outcomes for an invalid own capture file", async () => {
    const t = await tmp()
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    try {
      await MemoryReport.record(t.root, outcome({}))
      const [name] = await readdir(MemoryPaths.files(t.root).captures)
      if (!name) throw new Error("expected own capture file")
      await MemoryFs.write(path.join(MemoryPaths.files(t.root).captures, name), "{ invalid json")

      expect(await MemoryReport.list(t.root, "ses_report")).toEqual([])
      expect(warnings).toEqual([{ message: "memory capture report unreadable", meta: { err: expect.any(String) } }])
    } finally {
      MemoryLog.setWarn(() => {})
      await t.done()
    }
  })

  test("does not create capture storage for live-only outcomes or missing roots", async () => {
    const t = await tmp()
    try {
      const missing = path.join(t.root, "missing")
      expect(await MemoryReport.list(missing, "ses_report")).toEqual([])

      await MemoryReport.record(t.root, MemoryReport.build({ ...outcome({}), status: "checking" }))
      await MemoryReport.record(t.root, MemoryReport.build({ ...outcome({}), status: "cancelled" }))

      const names = await readdir(MemoryPaths.files(t.root).captures).catch((error: unknown) => {
        if (MemoryFs.miss(error)) return [] as string[]
        throw error
      })
      expect(names).toEqual([])
    } finally {
      await t.done()
    }
  })

  test("keeps the newest 200 outcomes in one session", async () => {
    const t = await tmp()
    try {
      for (let at = 0; at < 205; at++) {
        await MemoryReport.record(t.root, outcome({ at, messageID: `msg_${at}` }))
      }

      const result = await MemoryReport.list(t.root, "ses_report")
      expect(result).toHaveLength(200)
      expect(result[0]?.at).toBe(5)
      expect(result.at(-1)?.at).toBe(204)
    } finally {
      await t.done()
    }
  })

  test("prunes capture files to the newest 200 sessions", async () => {
    const t = await tmp()
    try {
      for (let at = 0; at < 205; at++) {
        await MemoryReport.record(t.root, outcome({ at, sessionID: `ses_${at}`, messageID: `msg_${at}` }))
      }

      const paths = MemoryPaths.files(t.root)
      expect(await readdir(paths.captures)).toHaveLength(200)
      expect(await MemoryReport.list(t.root, "ses_0")).toEqual([])
      expect(await MemoryReport.list(t.root, "ses_204")).toHaveLength(1)
    } finally {
      await t.done()
    }
  })

  test("does not expire an existing index after recording a capture", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      expect(await MemoryFiles.indexExpired(t.root)).toBe(false)

      await MemoryReport.record(t.root, outcome({ at: Date.now() }))

      expect(await MemoryFiles.indexExpired(t.root)).toBe(false)
    } finally {
      await t.done()
    }
  })

  test("fails a pending capture with one redacted persisted and published error", async () => {
    const t = await tmp()
    const events: (MemoryEvents.Status & { capture?: MemoryReport.Outcome })[] = []
    try {
      await Memory.enable({ root: t.root })
      MemoryEvents.setSink((input) => {
        events.push(input.payload)
      })
      MemoryReport.begin({ root: t.root, sessionID: "ses_report", messageID: "msg_report" })

      const secret = `sk-${"b".repeat(40)}`
      await MemoryReport.fail({ sessionID: "ses_report", error: secret })
      await MemoryReport.fail({ sessionID: "ses_report", error: "second error" })

      const saved = await MemoryReport.list(t.root, "ses_report")
      expect(saved).toHaveLength(1)
      expect(saved[0]?.status).toBe("error")
      expect(saved[0]?.error).not.toContain(secret)
      expect(events).toHaveLength(1)
      expect(events[0]?.state).toBe("error")
      expect(events[0]?.capture).toMatchObject({ status: "error", messageID: "msg_report" })
    } finally {
      MemoryEvents.setSink(() => {})
      await t.done()
    }
  })
})
