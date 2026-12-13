// fork_change - new file
import type { CaptureSkip } from "./parse"
import type { MemoryOperations } from "./operations"
import { MemoryRedact } from "./redact"
import { MemorySchema } from "../schema"
import { MemoryText } from "../text"
import { MemoryEvents } from "../effect/events"
import { MemoryLog } from "../effect/log"
import { MemoryFiles } from "../storage/store"

export namespace MemoryReport {
  const TEXT_LIMIT = 160

  export type Item = {
    action: "saved" | "updated"
    file: MemorySchema.Source
    section: string
    key: string
    text: string
  }

  export type Skip = {
    reason: CaptureSkip["reason"]
    text?: string
    duplicateOf?: string
  }

  export type Pick = {
    status: "budget"
    bytes: number
    budget: number
  }

  export type Outcome = {
    sessionID: string
    messageID: string
    at: number
    status: "checking" | "done" | "error" | "cancelled"
    items: Item[]
    skipped: Skip[]
    error?: string
    pick?: Pick
    tokens: number
  }

  type Written = MemoryOperations.Add & { updated?: boolean }

  export type Input = {
    sessionID: string
    messageID: string
    at?: number
    status: Outcome["status"]
    written?: Written[]
    skipped?: CaptureSkip[]
    error?: string
    pick?: Pick
    tokens?: number
  }

  type Pending = {
    root: string
    sessionID: string
    messageID: string
  }

  const pending = new Map<string, Pending>()

  function brief(input: string) {
    return MemoryText.brief(MemoryRedact.text(input), TEXT_LIMIT)
  }

  function item(input: Written): Item | undefined {
    if (!input.file || input.section === undefined) return undefined
    return {
      action: input.updated ? "updated" : "saved",
      file: input.file,
      section: input.section,
      key: input.key,
      text: brief(input.text),
    }
  }

  function skip(input: CaptureSkip): Skip {
    return {
      reason: input.reason,
      ...(input.reason === "secret" || input.text === undefined ? {} : { text: brief(input.text) }),
      ...(input.duplicateOf === undefined ? {} : { duplicateOf: input.duplicateOf }),
    }
  }

  export function build(input: Input): Outcome {
    return {
      sessionID: input.sessionID,
      messageID: input.messageID,
      at: input.at ?? Date.now(),
      status: input.status,
      items: (input.written ?? []).flatMap((entry) => {
        const next = item(entry)
        return next ? [next] : []
      }),
      skipped: (input.skipped ?? []).map(skip),
      ...(input.error === undefined ? {} : { error: brief(input.error) }),
      ...(input.pick === undefined ? {} : { pick: input.pick }),
      tokens: input.tokens ?? 0,
    }
  }

  export function begin(input: { root: string; sessionID: string; messageID: string }) {
    pending.set(input.sessionID, input)
  }

  export function clear(sessionID: string) {
    pending.delete(sessionID)
  }

  function message(error: unknown) {
    return error instanceof Error ? error.message : typeof error === "string" ? error : "memory capture report failed"
  }

  // fork_change start - terminal failures are live-only and clear only their own pending entry
  export async function end(input: { sessionID: string; status: "error" | "cancelled"; error?: string }) {
    const current = pending.get(input.sessionID)
    if (!current) return
    try {
      const state = await MemoryFiles.readState(current.root).catch((error: unknown) => {
        MemoryLog.warn("memory capture report state read failed", { err: brief(message(error)) })
        return MemorySchema.create()
      })
      const capture = build({
        sessionID: current.sessionID,
        messageID: current.messageID,
        status: input.status,
        ...(input.status === "error" && input.error !== undefined ? { error: input.error } : {}),
        tokens: 0,
      })
      await MemoryEvents.publish({
        event: "status",
        payload: MemoryEvents.status({
          root: current.root,
          state,
          phase: input.status === "error" ? "error" : "skipped",
          ...(input.status === "cancelled" ? { reason: "cancelled" } : {}),
          sessionID: current.sessionID,
          capture,
        }),
      })
    } catch (error) {
      MemoryLog.warn("memory capture report publish failed", { err: brief(message(error)) })
    } finally {
      if (pending.get(input.sessionID) === current) pending.delete(input.sessionID)
    }
  }
  // fork_change end
}
