// fork_change - new file
import { readdir } from "fs/promises"
import path from "path"
import type { CaptureSkip } from "./parse"
import type { MemoryOperations } from "./operations"
import { MemoryRedact } from "./redact"
import { MemorySchema } from "../schema"
import { MemoryText } from "../text"
import { MemoryEvents } from "../effect/events"
import { MemoryLog } from "../effect/log"
import { MemoryFs } from "../storage/fs"
import { MemoryPaths } from "../storage/paths"
import { MemoryFiles } from "../storage/store"
import { MemorySlug } from "../slug"

export namespace MemoryReport {
  const TEXT_LIMIT = 160
  const OUTCOME_LIMIT = 200
  const SESSION_LIMIT = 200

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

  type Stored = {
    version: 1
    sessionID: string
    updated: number
    outcomes: Record<string, Outcome>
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

  function file(root: string, sessionID: string) {
    const paths = MemoryPaths.files(root)
    const id = MemorySlug.safe(sessionID, { max: MemorySlug.max.label, fallback: "session" })
    return path.join(paths.captures, `${id}_${MemorySlug.hash(sessionID, "id")}.json`)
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

  function stored(input: unknown): input is Stored {
    if (typeof input !== "object" || input === null) return false
    if (!("version" in input) || !("sessionID" in input) || !("updated" in input) || !("outcomes" in input))
      return false
    if (input.version !== 1 || typeof input.sessionID !== "string" || typeof input.updated !== "number") return false
    return typeof input.outcomes === "object" && input.outcomes !== null && !Array.isArray(input.outcomes)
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

  // fork_change start - a corrupt report belongs to one session and must not break other captures
  async function read(file: string) {
    try {
      const text = await MemoryFs.read(file)
      if (text === undefined) return undefined
      const value: unknown = JSON.parse(text)
      if (!stored(value)) throw new Error(`invalid memory capture report: ${file}`)
      return value
    } catch (error) {
      if (MemoryFs.miss(error)) return undefined
      MemoryLog.warn("memory capture report unreadable", {
        err: brief(error instanceof Error ? error.message : String(error)),
      })
      return undefined
    }
  }
  // fork_change end

  // fork_change start - prune by file metadata so malformed reports are never parsed
  async function prune(root: string) {
    const captures = MemoryPaths.files(root).captures
    const names = await readdir(captures, { withFileTypes: true })
    const files = names
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => path.join(captures, entry.name))
    if (files.length <= SESSION_LIMIT) return
    const current = await Promise.all(files.map(async (file) => ({ file, mtime: await MemoryFs.mtime(file) })))
    await Promise.all(
      current
        .sort((left, right) => right.mtime - left.mtime)
        .slice(SESSION_LIMIT)
        .map(async (item) => {
          try {
            await MemoryFs.remove(item.file)
          } catch (error) {
            if (!MemoryFs.miss(error)) throw error
          }
        }),
    )
  }
  // fork_change end

  export async function record(root: string, outcome: Outcome) {
    if (outcome.status === "checking" || outcome.status === "cancelled") return
    await MemoryFiles.queue(root, async () => {
      const target = file(root, outcome.sessionID)
      const prior = await read(target)
      const outcomes = { ...prior?.outcomes, [outcome.messageID]: outcome }
      const keep = Object.values(outcomes)
        .sort((left, right) => left.at - right.at)
        .slice(-OUTCOME_LIMIT)
      const next: Stored = {
        version: 1,
        sessionID: outcome.sessionID,
        updated: Math.max(prior?.updated ?? 0, outcome.at),
        outcomes: Object.fromEntries(keep.map((item) => [item.messageID, item])),
      }
      await MemoryFs.write(target, `${JSON.stringify(next, null, 2)}\n`)
      await prune(root)
    })
  }

  export async function list(root: string, sessionID: string) {
    const captures = MemoryPaths.files(root).captures
    const names = await readdir(captures).catch((error: unknown) => {
      if (MemoryFs.miss(error)) return [] as string[]
      throw error
    })
    const target = file(root, sessionID)
    const current = names.includes(path.basename(target)) ? await read(target) : undefined
    return current && current.sessionID === sessionID ? Object.values(current.outcomes).sort((a, b) => a.at - b.at) : []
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

  export async function fail(input: { sessionID: string; error: string }) {
    const current = pending.get(input.sessionID)
    if (!current) return
    const capture = build({
      sessionID: current.sessionID,
      messageID: current.messageID,
      status: "error",
      error: input.error,
      tokens: 0,
    })
    try {
      await record(current.root, capture)
    } catch (error) {
      MemoryLog.warn("memory capture report write failed", { err: brief(message(error)) })
    }
    try {
      const state = await MemoryFiles.readState(current.root).catch((error: unknown) => {
        MemoryLog.warn("memory capture report state read failed", { err: brief(message(error)) })
        return MemorySchema.create()
      })
      await MemoryEvents.publish({
        event: "status",
        payload: MemoryEvents.status({
          root: current.root,
          state,
          phase: "error",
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

  // fork_change start - interruption is live-only and must never create a persisted report
  export async function cancel(sessionID: string) {
    const current = pending.get(sessionID)
    if (!current) return
    const capture = build({
      sessionID: current.sessionID,
      messageID: current.messageID,
      status: "cancelled",
      tokens: 0,
    })
    try {
      const state = await MemoryFiles.readState(current.root).catch((error: unknown) => {
        MemoryLog.warn("memory capture report state read failed", { err: brief(message(error)) })
        return MemorySchema.create()
      })
      await MemoryEvents.publish({
        event: "status",
        payload: MemoryEvents.status({
          root: current.root,
          state,
          phase: "skipped",
          reason: "cancelled",
          sessionID: current.sessionID,
          capture,
        }),
      })
    } catch (error) {
      MemoryLog.warn("memory capture report publish failed", { err: brief(message(error)) })
    } finally {
      if (pending.get(sessionID) === current) pending.delete(sessionID)
    }
  }
  // fork_change end
}
