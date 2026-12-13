// fork_change - new file
import type { MemoryCaptureOutcome } from "../types/messages/memory"

export type MemoryCaptureTranslate = (key: string, params?: Record<string, string | number>) => string

type CaptureItem = MemoryCaptureOutcome["items"][number]
type CaptureSkip = MemoryCaptureOutcome["skipped"][number]

const reasons: Record<string, string> = {
  duplicate: "chat.memory.capture.reason.duplicate",
  transient: "chat.memory.capture.reason.transient",
  unsupported: "chat.memory.capture.reason.unsupported",
  secret: "chat.memory.capture.reason.secret",
  too_specific: "chat.memory.capture.reason.tooSpecific",
  in_progress: "chat.memory.capture.reason.inProgress",
  policy_belongs_in_docs: "chat.memory.capture.reason.docs",
  out_of_scope: "chat.memory.capture.reason.outOfScope",
  self_referential: "chat.memory.capture.reason.selfReferential",
  quota_guard: "chat.memory.capture.reason.savingQuota",
  rate_limit_guard: "chat.memory.capture.reason.savingRateLimit",
  conflict: "chat.memory.capture.reason.conflict",
}

function reasonKey(value: string): string | undefined {
  if (["transient", "timeout", "timed_out", "request_timeout"].includes(value) || /\btimed out\b/.test(value)) {
    return "timeout"
  }
  if (
    ["rate_limit_guard", "rate_limit", "rate limited", "429"].includes(value) ||
    /\brate limit\b|\b429\b/.test(value)
  ) {
    return "rateLimit"
  }
  if (["quota_guard", "quota", "credit", "credits"].includes(value) || /\bquota\b|\bcredits?\b/.test(value)) {
    return "quota"
  }
  if (/\bparse_error\b|\b(?:could not|failed to) parse\b/.test(value)) return "parse"
  return undefined
}

export function captureReasonLabel(reason: string, t: MemoryCaptureTranslate): string {
  const value = reason.trim().replace(/\s+/g, " ")
  const lower = value.toLowerCase()
  const key = reasonKey(lower)
  if (key) return t(`chat.memory.capture.reason.${key}`)
  return value.slice(0, 120) || t("chat.memory.capture.reason.unknown")
}

function skipReason(reason: string, t: MemoryCaptureTranslate): string {
  const key = reasons[reason]
  return key ? t(key) : captureReasonLabel(reason, t)
}

function duplicateKey(value: string) {
  return value.slice(value.lastIndexOf(":") + 1)
}

export function captureItemText(item: CaptureItem | CaptureSkip, t: MemoryCaptureTranslate): string {
  if ("action" in item) {
    return t(`chat.memory.capture.item.${item.action}`, {
      file: item.file,
      section: item.section,
      key: item.key,
      value: item.text,
    })
  }

  const reason = skipReason(item.reason, t)
  const duplicate = item.duplicateOf ? t("chat.memory.capture.duplicate", { key: duplicateKey(item.duplicateOf) }) : ""
  if (item.reason === "secret" || !item.text) {
    return t("chat.memory.capture.item.skippedNoText", { reason, duplicate })
  }
  return t("chat.memory.capture.item.skipped", { reason, duplicate, value: item.text })
}

export function captureBudgetText(capture: MemoryCaptureOutcome, t: MemoryCaptureTranslate): string | undefined {
  if (!capture.pick) return undefined
  return t("chat.memory.capture.budgetExplanation", {
    bytes: capture.pick.bytes,
    budget: capture.pick.budget,
  })
}

export function captureSummary(capture: MemoryCaptureOutcome, t: MemoryCaptureTranslate): string {
  if (capture.status === "cancelled") return ""
  const suffix = capture.pick ? ` · ${t("chat.memory.capture.budget")}` : ""
  if (capture.status === "checking") return `${t("chat.memory.capture.checking")}${suffix}`
  if (capture.status === "error") {
    return `${t("chat.memory.capture.error", { reason: captureReasonLabel(capture.error ?? "", t) })}${suffix}`
  }
  if (capture.status !== "done") return ""

  const saved = capture.items.filter((item) => item.action === "saved").length
  const updated = capture.items.filter((item) => item.action === "updated").length
  const skipped = capture.skipped.length
  const parts = [
    saved > 0 ? t("chat.memory.capture.saved", { count: saved }) : "",
    updated > 0 ? t("chat.memory.capture.updated", { count: updated }) : "",
    skipped > 0 ? t("chat.memory.capture.skipped", { count: skipped }) : "",
  ].filter(Boolean)
  const summary =
    parts.length === 0 ? t("chat.memory.capture.empty") : t("chat.memory.capture.done", { summary: parts.join(" · ") })
  return `${summary}${suffix}`
}

export function lastChunk(start: number, size: number, total: number): boolean {
  return start + size >= total
}

export function mergeCaptureOutcomes(
  outcomes: readonly MemoryCaptureOutcome[],
  live: ReadonlyMap<string, MemoryCaptureOutcome | null>,
): Record<string, MemoryCaptureOutcome> {
  const next = Object.fromEntries(outcomes.map((item) => [item.messageID, item]))
  for (const [messageID, item] of live) {
    const current = next[messageID]
    if (item === null) delete next[messageID]
    else if (current && item.status === "checking" && current.status !== "checking") continue
    else next[messageID] = item
  }
  return next
}
