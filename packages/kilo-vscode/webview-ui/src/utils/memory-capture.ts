// fork_change - new file
import type { MemoryCaptureOutcome } from "../types/messages/memory"

export type MemoryCaptureTranslate = (key: string, params?: Record<string, string | number>) => string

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

const errors: Record<string, string> = {
  transient: "chat.memory.capture.reason.timeout",
  rate_limit_guard: "chat.memory.capture.reason.rateLimit",
  quota_guard: "chat.memory.capture.reason.quota",
  parse_error: "chat.memory.capture.reason.parse",
}

export function captureReasonLabel(reason: string, t: MemoryCaptureTranslate): string {
  const value = reason.trim()
  if (!value) return t("chat.memory.capture.reason.unknown")
  const key = errors[value.toLowerCase()]
  return key ? t(key) : value.slice(0, 120)
}

function skipReason(reason: string, t: MemoryCaptureTranslate): string {
  const key = reasons[reason]
  return key ? t(key) : captureReasonLabel(reason, t)
}

function duplicateKey(value: string) {
  return value.slice(value.lastIndexOf(":") + 1)
}

export function captureSkipLabel(item: CaptureSkip, t: MemoryCaptureTranslate): string {
  const reason = skipReason(item.reason, t)
  const duplicate = item.duplicateOf ? t("chat.memory.capture.duplicate", { key: duplicateKey(item.duplicateOf) }) : ""
  return `${reason}${duplicate}`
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

function captureBody(capture: MemoryCaptureOutcome, t: MemoryCaptureTranslate): string {
  const prefix = t("chat.memory.capture.done", { summary: "" })
  const full = captureSummary(capture, t)
  return full.startsWith(prefix) ? full.slice(prefix.length) : full
}

export function memorySummary(
  capture: MemoryCaptureOutcome | undefined,
  recalled: number | undefined,
  t: MemoryCaptureTranslate,
): string {
  const prefix = t("chat.memory.capture.done", { summary: "" }).trim()
  const recall = recalled === undefined ? undefined : t("chat.memory.capture.recalled", { count: recalled })
  if (!capture) return recall ? `${prefix} ${recall}` : ""
  if (recall === undefined) return captureSummary(capture, t)
  const body = captureBody(capture, t)
  return body ? `${prefix} ${recall} · ${body}` : `${prefix} ${recall}`
}

export function lastChunk(start: number, size: number, total: number): boolean {
  return start + size >= total
}

// fork_change start - live capture store
export type MemoryCaptureStore = Record<string, Record<string, MemoryCaptureOutcome>>

const CAPTURE_SESSION_LIMIT = 50

export function storeCapture(state: MemoryCaptureStore, outcome: MemoryCaptureOutcome): MemoryCaptureStore {
  const current = state[outcome.sessionID]
  if (outcome.status === "cancelled") {
    if (!current?.[outcome.messageID]) return state
    const messages = { ...current }
    delete messages[outcome.messageID]
    const next = { ...state }
    if (Object.keys(messages).length === 0) delete next[outcome.sessionID]
    else next[outcome.sessionID] = messages
    return next
  }

  if (current?.[outcome.messageID] === outcome) return state
  const next = {
    ...state,
    [outcome.sessionID]: { ...current, [outcome.messageID]: outcome },
  }
  if (current || Object.keys(next).length <= CAPTURE_SESSION_LIMIT) return next

  const oldest = Object.entries(next).reduce<{ sessionID: string; at: number } | undefined>(
    (found, [sessionID, messages]) => {
      const at = Object.values(messages).reduce((max, item) => Math.max(max, item.at), Number.NEGATIVE_INFINITY)
      if (!found || at < found.at) return { sessionID, at }
      return found
    },
    undefined,
  )
  if (!oldest) return next
  if (oldest.sessionID === outcome.sessionID) return state

  const limited = { ...next }
  delete limited[oldest.sessionID]
  return limited
}

/** A capture still checking cannot finish once its server connection is gone, so drop it. */
export function dropChecking(state: MemoryCaptureStore): MemoryCaptureStore {
  const found = Object.values(state).some((messages) =>
    Object.values(messages).some((item) => item.status === "checking"),
  )
  if (!found) return state
  return Object.fromEntries(
    Object.entries(state).flatMap(([sessionID, messages]) => {
      const kept = Object.entries(messages).filter(([, item]) => item.status !== "checking")
      return kept.length > 0 ? [[sessionID, Object.fromEntries(kept)]] : []
    }),
  )
}
// fork_change end
