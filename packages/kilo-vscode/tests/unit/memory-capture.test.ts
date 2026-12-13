import { describe, expect, it } from "bun:test"
import { skipReasons } from "@kilocode/kilo-memory/capture"
import type { MemoryCaptureOutcome } from "../../webview-ui/src/types/messages/memory"
import { dict } from "../../webview-ui/src/i18n/en"
import {
  captureItemText,
  captureReasonLabel,
  captureSummary,
  lastChunk,
  mergeCaptureOutcomes,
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

  it("renders secret skips without their text and appends the budget suffix", () => {
    const secret = { reason: "secret" as const, text: "do not render this" }
    expect(captureItemText(secret, translate)).toBe("skipped (secret)")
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
    expect(
      captureItemText({ reason: "duplicate", duplicateOf: "project.md:Facts:known", text: "Duplicate" }, translate),
    ).toBe("skipped (duplicate, same as known) — Duplicate")
  })

  it("uses specific labels for capture skip reasons", () => {
    expect(captureItemText({ reason: "transient", text: "Detail" }, translate)).toBe(
      "skipped (short-lived detail) — Detail",
    )
    expect(captureItemText({ reason: "in_progress", text: "Detail" }, translate)).toBe(
      "skipped (current work in progress) — Detail",
    )
    expect(captureItemText({ reason: "unsupported", text: "Detail" }, translate)).toBe(
      "skipped (not supported by the conversation) — Detail",
    )
    expect(captureItemText({ reason: "quota_guard", text: "Detail" }, translate)).toBe(
      "skipped (saving quota) — Detail",
    )
    expect(captureItemText({ reason: "rate_limit_guard", text: "Detail" }, translate)).toBe(
      "skipped (saving rate limit) — Detail",
    )

    for (const reason of skipReasons) {
      const line = captureItemText({ reason, text: "Detail" }, translate)
      expect(line).not.toContain("chat.memory.capture")
      expect(line).not.toContain("{{")
    }
  })

  it("keeps error labels resolved without leaking translation keys", () => {
    expect(captureReasonLabel("transient", translate)).toBe("timeout")

    for (const reason of ["transient", "parse_error", "rate_limit_guard", "quota_guard"] as const) {
      expect(captureReasonLabel(reason, translate)).not.toContain("chat.memory.capture")
      expect(captureSummary(base({ status: "error", error: reason }), translate)).not.toContain("chat.memory.capture")
    }
  })

  it("marks only the final chunk of a two-chunk message", () => {
    expect(lastChunk(0, 2, 3)).toBe(false)
    expect(lastChunk(2, 2, 3)).toBe(true)
  })

  it("keeps live outcomes over a stale loaded snapshot, including cancellations", () => {
    const persisted = base({ messageID: "persisted" })
    const cancelled = base({ messageID: "cancelled" })
    const live = base({ messageID: "live", status: "checking" })

    expect(
      mergeCaptureOutcomes(
        [persisted, cancelled],
        new Map([
          ["live", live],
          ["cancelled", null],
        ]),
      ),
    ).toEqual({ persisted, live })
  })

  it("keeps a loaded terminal outcome over a live checking outcome for the same message", () => {
    const done = base({
      messageID: "same",
      items: [{ action: "saved", file: "project.md", section: "Facts", key: "rule", text: "Rule" }],
    })
    const checking = base({ messageID: "same", status: "checking" })

    expect(mergeCaptureOutcomes([done], new Map([["same", checking]]))).toEqual({ same: done })
  })
})
