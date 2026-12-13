import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { mkdtemp, rm } from "fs/promises"
import os from "os"
import path from "path"
import { skipReasons } from "../src/capture/parse"
import { MemoryReport } from "../src/capture/report"
import { Memory } from "../src/memory"
import { MemoryEvents } from "../src/effect/events"

async function tmp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-memory-report-"))
  return {
    root: path.join(dir, "memory"),
    async done() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

async function captured(fn: (ctx: { root: string; events: MemoryEvents.Status[] }) => Promise<void>) {
  const t = await tmp()
  const events: MemoryEvents.Status[] = []
  try {
    await Memory.enable({ root: t.root })
    MemoryEvents.setSink((input) => {
      events.push(input.payload)
    })
    await fn({ root: t.root, events })
  } finally {
    MemoryEvents.setSink(() => {})
    await t.done()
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

  test("event outcomes accept every skip reason the parser can produce", () => {
    const parse = Schema.decodeUnknownSync(MemoryEvents.Outcome)

    for (const reason of skipReasons) {
      const value = {
        sessionID: "ses_report",
        messageID: "msg_report",
        at: 1,
        status: "done",
        items: [],
        skipped: [{ reason, text: "text" }],
        tokens: 0,
      }

      expect(parse(value).skipped).toEqual([{ reason, text: "text" }])
    }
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

  test("ends a pending capture with one redacted published error", async () => {
    await captured(async ({ root, events }) => {
      MemoryReport.begin({ root, sessionID: "ses_report", messageID: "msg_report" })

      const secret = `sk-${"b".repeat(40)}`
      await MemoryReport.end({ sessionID: "ses_report", status: "error", error: secret })

      expect(events).toHaveLength(1)
      expect(events[0]?.state).toBe("error")
      expect(events[0]?.capture).toMatchObject({ status: "error", messageID: "msg_report" })
      expect(events[0]?.capture?.error).not.toContain(secret)

      await MemoryReport.end({ sessionID: "ses_report", status: "error", error: "second error" })
      expect(events).toHaveLength(1)
    })
  })

  test("ends a pending capture as cancelled and clears it", async () => {
    await captured(async ({ root, events }) => {
      MemoryReport.begin({ root, sessionID: "ses_report", messageID: "msg_report" })

      await MemoryReport.end({ sessionID: "ses_report", status: "cancelled" })

      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        state: "skipped",
        reason: "cancelled",
        capture: { status: "cancelled", messageID: "msg_report" },
      })

      await MemoryReport.end({ sessionID: "ses_report", status: "cancelled" })
      expect(events).toHaveLength(1)
    })
  })
})
