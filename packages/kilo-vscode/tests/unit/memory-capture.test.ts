import { describe, expect, it } from "bun:test"
import { skipReasons } from "@kilocode/kilo-memory/capture"
import type { MemoryCaptureOutcome } from "../../webview-ui/src/types/messages/memory"
import { dict } from "../../webview-ui/src/i18n/en"
import {
  captureReasonLabel,
  captureSkipLabel,
  captureSummary,
  dropChecking,
  lastChunk,
  memorySummary,
  storeCapture,
} from "../../webview-ui/src/utils/memory-capture"

const translate = (key: string, params?: Record<string, string | number>) =>
  (dict[key as keyof typeof dict] ?? key).replaceAll(/{{(\w+)}}/g, (_, name: string) =>
    String(params?.[name] ?? `{{${name}}}`),
  )

const base = (patch: Partial<MemoryCaptureOutcome> = {}): MemoryCaptureOutcome => ({
  sessionID: "ses_capture",
  messageID: "msg_capture",
  at: 123,
  status: "done",
  items: [],
  skipped: [],
  tokens: 4,
  ...patch,
})

describe("memory capture formatting", () => {
  it("formats each capture status and omits zero summary parts", () => {
    expect(captureSummary(base({ status: "checking" }), translate)).toBe("Memory · checking…")
    expect(
      captureSummary(
        base({
          items: [
            { action: "saved", file: "project.md", section: "Facts", key: "one", text: "One" },
            { action: "saved", file: "project.md", section: "Facts", key: "two", text: "Two" },
            { action: "updated", file: "project.md", section: "Facts", key: "three", text: "Three" },
          ],
          skipped: [{ reason: "duplicate", text: "Duplicate" }],
        }),
        translate,
      ),
    ).toBe("Memory · saved 2 · updated 1 · skipped 1")
    expect(
      captureSummary(
        base({ items: [{ action: "saved", file: "project.md", section: "Facts", key: "one", text: "One" }] }),
        translate,
      ),
    ).toBe("Memory · saved 1")
    expect(captureSummary(base(), translate)).toBe("Memory · checked, nothing new")
    expect(captureSummary(base({ status: "error", error: "parse_error" }), translate)).toBe(
      "Memory · not saved: could not parse the reply",
    )
    expect(captureSummary(base({ status: "error", error: "provider exploded" }), translate)).toBe(
      "Memory · not saved: provider exploded",
    )
  })

  it("labels skipped records and keeps duplicate wording visible", () => {
    const secret = { reason: "secret" as const, text: "do not render this" }
    expect(captureSkipLabel(secret, translate)).toBe("secret")
    expect(
      captureSkipLabel({ reason: "duplicate", duplicateOf: "project.md:Facts:known", text: "Duplicate" }, translate),
    ).toBe("duplicate, same as known")
    expect(
      captureSummary(
        base({
          items: [{ action: "saved", file: "project.md", section: "Facts", key: "one", text: "One" }],
          pick: { status: "budget", bytes: 120, budget: 100 },
        }),
        translate,
      ),
    ).toBe("Memory · saved 1 · key list over budget")
    expect(captureReasonLabel("timeout", translate)).toBe("timeout")
    expect(captureReasonLabel("generate_failed", translate)).toBe("generate_failed")
    expect(captureReasonLabel("sparse_input", translate)).toBe("sparse_input")
    expect(captureReasonLabel("request_id=14290", translate)).toBe("request_id=14290")
    expect(captureReasonLabel("timeout_disabled", translate)).toBe("timeout_disabled")
    expect(captureReasonLabel("corporate limits", translate)).toBe("corporate limits")
  })

  it("uses specific labels for capture skip reasons", () => {
    expect(captureSkipLabel({ reason: "transient", text: "Detail" }, translate)).toBe("short-lived detail")
    expect(captureSkipLabel({ reason: "in_progress", text: "Detail" }, translate)).toBe("current work in progress")
    expect(captureSkipLabel({ reason: "unsupported", text: "Detail" }, translate)).toBe(
      "not supported by the conversation",
    )
    expect(captureSkipLabel({ reason: "quota_guard", text: "Detail" }, translate)).toBe("saving quota")
    expect(captureSkipLabel({ reason: "rate_limit_guard", text: "Detail" }, translate)).toBe("saving rate limit")

    for (const reason of skipReasons) {
      const keys: string[] = []
      const line = captureSkipLabel({ reason, text: "Detail" }, (key, params) => {
        keys.push(key)
        return translate(key, params)
      })
      expect(keys.filter((key) => key.startsWith("chat.memory.capture.reason.") && key in dict)).toHaveLength(1)
      expect(line).not.toContain("{{")
    }
  })

  it("combines recall and capture into one turn memory summary", () => {
    const saved = base({ items: [{ action: "saved", file: "project.md", section: "Facts", key: "one", text: "One" }] })

    expect(memorySummary(undefined, 3, translate)).toBe("Memory · recalled 3")
    expect(memorySummary(saved, undefined, translate)).toBe(captureSummary(saved, translate))
    expect(memorySummary(saved, 3, translate)).toBe("Memory · recalled 3 · saved 1")
    expect(memorySummary(base(), 3, translate)).toBe("Memory · recalled 3 · checked, nothing new")
    expect(memorySummary(base({ status: "checking" }), 2, translate)).toBe("Memory · recalled 2 · checking…")
  })

  it("maps only the server error codes and shows other reasons as received", () => {
    expect(captureReasonLabel("transient", translate)).toBe("timeout")
    expect(captureReasonLabel("rate_limit_guard", translate)).toBe("rate limit")
    expect(captureReasonLabel("quota_guard", translate)).toBe("quota")
    expect(captureReasonLabel("parse_error", translate)).toBe("could not parse the reply")
    expect(captureReasonLabel("", translate)).toBe("unknown error")
    expect(captureReasonLabel("429", translate)).toBe("429")
    expect(captureReasonLabel("request_timeout", translate)).toBe("request_timeout")
    expect(captureReasonLabel("  provider exploded  ", translate)).toBe("provider exploded")
    expect(captureReasonLabel("x".repeat(160), translate)).toBe("x".repeat(120))

    for (const reason of ["transient", "parse_error", "rate_limit_guard", "quota_guard"] as const) {
      expect(captureReasonLabel(reason, translate)).not.toContain("chat.memory.capture")
      expect(captureSummary(base({ status: "error", error: reason }), translate)).not.toContain("chat.memory.capture")
    }
  })

  it("marks only the final chunk of a two-chunk message", () => {
    expect(lastChunk(0, 2, 3)).toBe(false)
    expect(lastChunk(2, 2, 3)).toBe(true)
  })

  it("upserts outcomes by session and message", () => {
    const outcome = base({ sessionID: "ses_one", messageID: "msg_one" })

    expect(storeCapture({}, outcome)).toEqual({ ses_one: { msg_one: outcome } })
  })

  it("cancels a message and removes an empty session", () => {
    const outcome = base({ sessionID: "ses_one", messageID: "msg_one" })
    const state = storeCapture({}, outcome)
    const unknown = storeCapture(state, base({ sessionID: "ses_one", messageID: "missing", status: "cancelled" }))

    expect(unknown).toBe(state)
    expect(storeCapture(state, base({ sessionID: "ses_one", messageID: "msg_one", status: "cancelled" }))).toEqual({})
  })

  it("keeps outcomes from another session", () => {
    const first = base({ sessionID: "ses_one", messageID: "msg_one" })
    const second = base({ sessionID: "ses_two", messageID: "msg_two" })

    expect(storeCapture(storeCapture({}, first), second)).toEqual({
      ses_one: { msg_one: first },
      ses_two: { msg_two: second },
    })
  })

  it("drops the session with the oldest newest outcome at the cap", () => {
    const first = base({ sessionID: "ses_first", messageID: "msg_old", at: 1 })
    const refreshed = base({ sessionID: "ses_first", messageID: "msg_new", at: 100 })
    const others = Array.from({ length: 49 }, (_, index) =>
      base({ sessionID: `ses_${index}`, messageID: `msg_${index}`, at: index + 2 }),
    )
    const state = [first, refreshed, ...others].reduce((current, outcome) => storeCapture(current, outcome), {})
    const newest = base({ sessionID: "ses_new", messageID: "msg_new", at: 200 })

    const next = storeCapture(state, newest)

    expect(Object.keys(next)).toHaveLength(50)
    expect(next.ses_0).toBeUndefined()
    expect(next.ses_first).toEqual({ msg_old: first, msg_new: refreshed })
    expect(next.ses_new).toEqual({ msg_new: newest })
  })

  it("does not drop a session when upserting an existing session", () => {
    const last = base({ sessionID: "ses_49", messageID: "msg_49", at: 49 })
    const outcomes = [
      ...Array.from({ length: 49 }, (_, index) =>
        base({ sessionID: `ses_${index}`, messageID: `msg_${index}`, at: index }),
      ),
      last,
    ]
    const state = outcomes.reduce((current, outcome) => storeCapture(current, outcome), {})
    const replacement = base({ sessionID: "ses_0", messageID: "msg_0", at: 100 })

    const next = storeCapture(state, replacement)

    expect(Object.keys(next)).toHaveLength(50)
    expect(next.ses_0).toEqual({ msg_0: replacement })
    expect(next.ses_49).toEqual({ msg_49: last })
  })

  it("keeps the same state when a stale new session is immediately evicted", () => {
    const outcomes = Array.from({ length: 50 }, (_, index) =>
      base({ sessionID: `ses_${index}`, messageID: `msg_${index}`, at: index + 1 }),
    )
    const state = outcomes.reduce((current, outcome) => storeCapture(current, outcome), {})
    const stale = base({ sessionID: "ses_stale", messageID: "msg_stale", at: 0 })

    expect(storeCapture(state, stale)).toBe(state)
  })

  it("drops checking outcomes and emptied sessions when the connection is lost", () => {
    const running = base({ sessionID: "ses_a", messageID: "msg_running", status: "checking" })
    const done = base({ sessionID: "ses_a", messageID: "msg_done" })
    const failed = base({ sessionID: "ses_a", messageID: "msg_failed", status: "error", error: "timeout" })
    const other = base({ sessionID: "ses_b", messageID: "msg_other", status: "checking" })
    const state = [running, done, failed, other].reduce((current, outcome) => storeCapture(current, outcome), {})

    expect(dropChecking(state)).toEqual({ ses_a: { msg_done: done, msg_failed: failed } })
  })

  it("keeps the same state when no capture is checking", () => {
    const state = storeCapture({}, base())

    expect(dropChecking(state)).toBe(state)
  })
})
