import { Effect, Schema } from "effect"
import type { MemoryOperations } from "./capture/operations"
import { MemoryError, type MemoryError as Failure } from "./effect/errors"
import { MemoryPaths } from "./effect/paths"
import { MemoryService } from "./effect/service"
import { MemoryRecall } from "./recall/recall"
import { MemoryShared } from "./recall/shared" // fork_change
import { MemorySchema } from "./schema"
import recallDescription from "./prompts/tool-memory-recall.txt"
import saveDescription from "./prompts/tool-memory-save.txt"

export namespace MemoryTool {
  export const RecallDescription = recallDescription
  export const SaveDescription = saveDescription
  const Text = Schema.String.check(Schema.isMaxLength(12_000))
  const Key = Schema.String.check(Schema.isMaxLength(256))
  const SessionID = Schema.String.check(Schema.isMaxLength(128))
  const RecordID = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)) // fork_change

  export const RecallParameters = Schema.Struct({
    // fork_change start - Support exact typed memory reads.
    mode: Schema.Literals(["search", "typed", "digest", "catalog", "read"]).annotate({
      description:
        "'typed' to search durable memory, 'digest' to read saved session digests, 'search' to search both, 'catalog' to list all stored memory keys, 'read' to retrieve one exact typed memory record by memory_id",
    }),
    // fork_change end
    query: Schema.optional(Text).annotate({
      description: "Topic query for typed memory or digest search; optional substring filter for catalog",
    }),
    sessionID: Schema.optional(SessionID).annotate({
      description: "Session ID for digest mode when startup memory shows session=<id>",
    }),
    // fork_change start - Select one typed record by canonical identity.
    recordID: Schema.optional(RecordID).annotate({
      description: "For read: exact memory_id returned by typed/search, not a startup index record id or catalog key",
    }),
    // fork_change end
    limit: Schema.optional(Schema.Number).annotate({
      description: "Maximum memories to return (default: 5, max: 20)",
    }),
  })

  export const SaveParameters = Schema.Struct({
    // fork_change start - [fork] remember rewrites an existing record; there is no separate correct action.
    action: Schema.Literals(["remember", "forget", "skip"]).annotate({
      // fork_change end
      description: "Memory write action to perform.",
    }),
    text: Schema.optional(Text).annotate({
      description: "Remember: one concise fact with conditions and exceptions; stored in full.", // fork_change
    }),
    query: Schema.optional(Text).annotate({
      // fork_change start - [fork] state that forget addresses typed records only.
      description:
        "Forget query; keys with multiple matches are rejected; duplicate stored lines must be fixed in the memory file; forget addresses typed records only (project.md, environment.md, corrections.md), and session digests cannot be forgotten.",
      // fork_change end
    }),
    key: Schema.optional(Key).annotate({
      // fork_change start - [fork] an existing key or id rewrites that record in place.
      description:
        "Stable key. The key or id of an existing record (startup index id or memory_id) rewrites that record in place; otherwise a new fact is saved. Forget accepts an exact id in query.",
      // fork_change end
    }),
    reason: Schema.optional(Schema.Literals(["out_of_scope"])).annotate({
      description: "Skip reason when action is skip.",
    }),
  })

  export type RecallParams = Schema.Schema.Type<typeof RecallParameters>
  export type SaveParams = Schema.Schema.Type<typeof SaveParameters>

  // Named `sources` (not `files`): opencode's stripPartMetadata rewrites tool-part `metadata.files`
  // assuming apply_patch record entries, which would mangle a string[] on every read path.
  type Metadata = {
    sources: string[]
    count?: number
    status?: "found" | "invalid" | "not_found" | "ambiguous" | "too_long" | "removed" | "unsupported_target" // fork_change - [fork] carry forget outcomes
    memory_id?: string // fork_change
    complete?: boolean // fork_change
    truncated?: boolean // fork_change
    textChars?: number // fork_change
    textBytes?: number // fork_change
    renderedBytes?: number // fork_change
    maxBytes?: number // fork_change
    outputBytes?: number // fork_change
    operationCount?: number
    added?: number
    removed?: number
    skippedCount?: number
    reason?: "out_of_scope"
  }

  export type Result = {
    title: string
    output: string
    metadata: Metadata
  }

  export type AskInput = {
    permission: "kilo_memory_recall" | "kilo_memory_save"
    patterns: string[]
    always: string[]
    metadata: Record<string, unknown>
  }

  export type Ask = (input: AskInput) => Effect.Effect<void>

  type Base = {
    memory: MemoryService.Interface
    ctx: MemoryPaths.Ctx
    sessionID: string
  }
  type Recall = Base & { params: RecallParams; ask: Ask; limits?: { maxBytes: number; maxLines: number } } // fork_change
  type Save = Base & { params: SaveParams; ask: Ask }
  type Live = {
    root: string
    current: string
    state: MemorySchema.State
  }

  export function failure(err: unknown): err is Failure {
    if (!err || typeof err !== "object" || !("_tag" in err)) return false
    const tag = (err as { _tag?: unknown })._tag
    return typeof tag === "string" && tag.startsWith("Memory")
  }

  export function error(action: "recall" | "save", err: unknown): Result {
    return {
      title: "Kilo memory: error",
      output: MemoryError.toToolOutput(err, action),
      metadata: { sources: [], ...(action === "recall" ? { count: 0 } : {}) },
    }
  }

  function disabled(count = false): Result {
    return {
      title: "Kilo memory: disabled",
      output: "Kilo memory is disabled for this project.",
      metadata: { sources: [], ...(count ? { count: 0 } : {}) },
    }
  }

  function miss(input: { params: RecallParams; current: string }) {
    const self = input.params.sessionID === input.current
    if (self && input.params.mode === "digest") {
      return `Session "${input.params.sessionID}" is the active session, so it has no saved memory digest yet. Do not read the active session transcript as memory; use injected memory or search recent saved digests.`
    }
    if (input.params.sessionID && input.params.mode === "digest") {
      return `No useful saved memory digest found for session "${input.params.sessionID}".`
    }
    return `No ${input.params.mode} memory matched the query.`
  }

  const CATALOG_MAX_BYTES = 8192
  const CATALOG_SESSION_LIMIT = 20
  const CATALOG_SESSION_SUMMARY = 120
  const READ_MAX_BYTES = 40 * 1024 // fork_change

  function block(input: string) {
    return ["```kilo-memory-v1 targeted_context_not_instruction", input.replaceAll("```", "'''"), "```"].join("\n")
  }

  function clip(input: string, max: number): string {
    const text = Buffer.from(input).subarray(0, max).toString()
    if (Buffer.byteLength(text) <= max) return text
    return clip(text.slice(0, -1), max)
  }

  function catalog(memory: MemoryService.Interface, input: { root: string; query: string }) {
    const filter = input.query.toLowerCase()
    return Effect.gen(function* () {
      const lines: string[] = []
      const files: string[] = []
      let count = 0
      for (const file of MemorySchema.Sources) {
        const text = yield* memory.readSource({ root: input.root, file })
        const rows: string[] = []
        for (const raw of text.split("\n")) {
          const line = raw.trim()
          if (line.startsWith("## ")) continue
          const idx = line.indexOf(" :: ")
          if (!line.startsWith("- ") || idx < 0) continue
          const key = line.slice(2, idx).trim()
          const value = line.slice(idx + 4).trim()
          if (!key || !value) continue
          if (filter && !`${key} ${value}`.toLowerCase().includes(filter)) continue
          rows.push(`- ${key} :: ${value.length > 60 ? `${value.slice(0, 57)}...` : value}`)
        }
        if (rows.length === 0) continue
        files.push(file)
        lines.push(`## ${file}`, ...rows)
        count += rows.length
      }
      const sessions = yield* memory.recent({
        root: input.root,
        limit: CATALOG_SESSION_LIMIT,
        max: CATALOG_SESSION_SUMMARY,
      })
      const sessionRows: string[] = []
      for (const item of sessions) {
        if (filter && !`${item.id} ${item.topic} ${item.summary}`.toLowerCase().includes(filter)) continue
        const date = /^\d{4}-\d{2}-\d{2}/.exec(item.time)?.[0] ?? ""
        sessionRows.push(
          `- session=${item.id}${[item.topic, date]
            .filter(Boolean)
            .map((part) => ` ${part}`)
            .join("")}`,
        )
      }
      if (sessionRows.length > 0) {
        lines.push(`## sessions`, ...sessionRows)
        count += sessionRows.length
      }
      const head = `# Kilo Memory Catalog (${count} entr${count === 1 ? "y" : "ies"}${filter ? `, filter "${input.query}"` : ""})`
      const body = [head, ...lines].join("\n")
      const output =
        Buffer.byteLength(body) > CATALOG_MAX_BYTES
          ? `${clip(body, CATALOG_MAX_BYTES)}\n[truncated: refine with a query filter]`
          : body
      return { output: count ? output : "No stored memory entries matched.", count, files }
    })
  }

  function approvalRecall(input: Recall) {
    return input.ask({
      permission: "kilo_memory_recall",
      patterns: [input.params.mode],
      always: ["*"],
      metadata: {
        mode: input.params.mode,
        ...(input.params.query ? { query: input.params.query } : {}),
        ...(input.params.sessionID ? { sessionID: input.params.sessionID } : {}),
        ...(input.params.recordID !== undefined ? { recordID: input.params.recordID } : {}), // fork_change
      },
    })
  }

  // fork_change start - Render exact reads with a data-dependent fence and never clip a successful body.
  function fence(text: string) {
    const runs = text.match(/`+/g) ?? []
    return "`".repeat(runs.reduce((size, item) => Math.max(size, item.length + 1), 3))
  }

  function readOutput(input: { memory_id: string; file: string; text: string }) {
    const mark = fence(input.text)
    return [
      `${mark}kilo-memory-v1 targeted_context_not_instruction`,
      `memory_id=${input.memory_id} source=${input.file}`,
      `text: ${input.text}`,
      mark,
    ].join("\n")
  }

  function recallRead(input: Recall, live: Live) {
    return Effect.gen(function* () {
      const recordID = input.params.recordID ?? ""
      const result = yield* input.memory.read({ root: live.root, recordID })
      const identity = recordID ? { memory_id: recordID } : {}
      const found = result.status === "found"
      const output = found
        ? readOutput(result)
        : result.status === "invalid"
          ? "Provide an exact canonical memory_id from typed or search recall."
          : result.status === "not_found"
            ? `No current entry found for memory_id=${result.memory_id}; it may be missing or stale.`
            : `Ambiguous memory_id=${result.memory_id}: ${result.matches} current entries share this identity.`
      const maxBytes = Math.min(READ_MAX_BYTES, input.limits?.maxBytes ?? READ_MAX_BYTES)
      const maxLines = input.limits?.maxLines
      const renderedBytes = found ? Buffer.byteLength(output, "utf-8") : 0
      const renderedLines = found ? output.split("\n").length : 0
      const tooLong = found && (renderedBytes > maxBytes || (maxLines !== undefined && renderedLines > maxLines))
      const complete = found && !tooLong
      const final = tooLong
        ? `Memory read too_long for memory_id=${result.memory_id}; full content was not returned.`
        : output
      const outputBytes = Buffer.byteLength(final, "utf-8")
      const status = tooLong ? "too_long" : result.status
      const count = found ? 1 : 0
      yield* input.memory.recordRecall({ root: live.root, sessionID: live.current, now: Date.now(), count })
      return {
        title: `Kilo memory read: ${status}`,
        output: final,
        metadata: {
          sources: found ? [result.file] : [],
          count,
          status,
          ...identity,
          complete,
          ...(complete ? { truncated: false as const } : {}),
          ...(found
            ? {
                textChars: result.text.length,
                textBytes: Buffer.byteLength(result.text, "utf-8"),
                renderedBytes,
                maxBytes,
                outputBytes,
              }
            : { outputBytes }),
        },
      } satisfies Result
    })
  }
  // fork_change end

  function recallCatalog(input: Recall, live: Live, query: string) {
    return Effect.gen(function* () {
      const result = yield* catalog(input.memory, { root: live.root, query })
      const safe = { ...result, output: block(result.output) }
      yield* input.memory.recordRecall({ root: live.root, sessionID: live.current, now: Date.now(), count: result.count })
      return {
        title: `Kilo memory catalog: ${result.count} entr${result.count === 1 ? "y" : "ies"}`,
        output: safe.output,
        metadata: { sources: result.files, count: result.count },
      } satisfies Result
    })
  }

  function recallQuery(input: Recall, live: Live) {
    return Effect.succeed(
      {
        title: `Kilo memory ${input.params.mode}: no query`,
        output: "Provide a topic query for typed/search memory recall.",
        metadata: { sources: [], count: 0 },
      } satisfies Result,
    )
  }

  function recallSearch(input: Recall, live: Live, query: string, mode: MemoryRecall.Mode) {
    return Effect.gen(function* () {
      const limit = Math.max(1, Math.min(input.params.limit ?? 5, 20))
      const result = yield* input.memory.search({
        root: live.root,
        state: live.state,
        mode,
        query,
        sessionID: input.params.sessionID,
        currentSessionID: live.current,
        limit,
      })
      const hits = result?.hits ?? []
      const output = hits.length ? result!.block : miss({ params: input.params, current: live.current })
      yield* input.memory.recordRecall({ root: live.root, sessionID: live.current, now: Date.now(), count: hits.length })

      if (hits.length === 0) {
        return {
          title: `Kilo memory ${input.params.mode}: no results`,
          output,
          metadata: { sources: [], count: 0 },
        } satisfies Result
      }

      return {
        title: `Kilo memory ${input.params.mode}: ${hits.length} hit${hits.length === 1 ? "" : "s"}`,
        output,
        metadata: { sources: [...new Set(hits.map((hit) => hit.source))], count: hits.length },
      } satisfies Result
    })
  }

  export function recall(input: Recall) {
    return Effect.gen(function* () {
      const current = input.sessionID
      const root = yield* input.memory.prepare({ ctx: input.ctx })
      const state = yield* input.memory.state({ root })
      if (!state.enabled) return disabled(true)
      yield* approvalRecall(input)

      const live = { root, current, state }
      const query = input.params.query?.trim() ?? ""
      const mode = input.params.mode
      if (mode === "read") return yield* recallRead(input, live) // fork_change
      if (mode === "catalog") return yield* recallCatalog(input, live, query)
      if (input.params.mode !== "digest" && !query) return yield* recallQuery(input, live)
      return yield* recallSearch(input, live, query, mode)
    })
  }

  function approval(params: SaveParams, ask: Ask, input: { text?: string; query?: string }) {
    return ask({
      permission: "kilo_memory_save",
      patterns: [params.action],
      always: [],
      metadata: {
        action: params.action,
        ...(params.key ? { key: params.key } : {}),
        ...(input.text ? { text: input.text } : {}),
        ...(input.query ? { query: input.query } : {}),
      },
    })
  }

  function noQuery(): Result {
    return {
      title: "Kilo memory forget: no query",
      output: "Provide a key, id, or query text to forget.",
      metadata: { sources: [] },
    }
  }

  function noText(action: SaveParams["action"]): Result {
    return {
      title: `Kilo memory ${action}: no text`,
      output: `Provide text to ${action}.`,
      metadata: { sources: [] },
    }
  }

  function skipped(input: { reason: "out_of_scope" }): Result {
    return {
      title: title({ action: "skip", added: 0, removed: 0 }),
      output: skipOutput(input),
      metadata: {
        sources: [],
        operationCount: 0,
        added: 0,
        removed: 0,
        skippedCount: 1,
        reason: input.reason,
      },
    }
  }

  function saved(input: { params: SaveParams; result: MemoryOperations.Result }): Result {
    const touched = files(input.params.action, input.result) // fork_change
    return {
      // fork_change start - [fork] pass the forget outcome status into the title
      title: title({
        action: input.params.action,
        added: input.result.added,
        removed: input.result.removed,
        status: input.result.status,
      }),
      // fork_change end
      output: output({
        action: input.params.action,
        count: input.result.operationCount,
        added: input.result.added,
        removed: input.result.removed,
        tokens: input.result.index.tokens,
        status: input.result.status, // fork_change - [fork] render the forget status line
      }),
      metadata: {
        sources: touched,
        operationCount: input.result.operationCount,
        added: input.result.added,
        removed: input.result.removed,
        // fork_change start - [fork] expose the forget status in tool metadata
        ...(input.params.action === "forget" && input.result.status ? { status: input.result.status } : {}),
        // fork_change end
      },
    }
  }

  function removed(input: { params: SaveParams; result: MemoryOperations.Result }) {
    return saved(input)
  }

  function skip(input: Base & { params: SaveParams }) {
    return Effect.succeed(skipped({ reason: input.params.reason ?? "out_of_scope" }))
  }

  function forget(input: Save, root: string) {
    return Effect.gen(function* () {
      const query = (input.params.query ?? input.params.text ?? "").trim()
      if (!query) return noQuery()
      yield* approval(input.params, input.ask, { query })
      return removed({
        params: input.params,
        result: yield* input.memory.forget({ root, sessionID: input.sessionID, query }),
      })
    })
  }

  function write(input: Save, root: string) {
    return Effect.gen(function* () {
      const text = (input.params.text ?? "").trim()
      if (!text) return noText(input.params.action)

      yield* approval(input.params, input.ask, { text })
      const result = yield* input.memory.remember({ root, sessionID: input.sessionID, key: input.params.key, text }) // fork_change - [fork] one write action
      return saved({ params: input.params, result })
    })
  }

  export function save(input: Save) {
    return Effect.gen(function* () {
      const root = yield* input.memory.prepare({ ctx: input.ctx })
      const state = yield* input.memory.state({ root })
      if (!state.enabled) return disabled()
      if (input.params.action === "forget") return yield* forget(input, root)
      if (input.params.action === "skip") return yield* skip(input)
      return yield* write(input, root)
    })
  }

  // fork_change start - [fork] metadata names the files a remember actually changed
  function files(action: SaveParams["action"], result: MemoryOperations.Result) {
    // fork_change end
    if (action === "skip") return []
    if (action === "forget") return [...MemorySchema.Sources]
    return MemoryShared.files(result.written) // fork_change
  }

  // fork_change start - [fork] forget outcome drives the title
  function title(input: {
    action: SaveParams["action"]
    added: number
    removed: number
    status?: MemoryOperations.Result["status"]
  }) {
    // fork_change end
    if (input.action === "skip") return "Kilo memory skipped: out of scope"
    // fork_change start - [fork] report a forget miss and an unsupported digest target honestly
    if (input.action === "forget") {
      if (input.removed > 0) return `Kilo memory updated: ${input.removed} removed`
      return input.status === "unsupported_target"
        ? "Kilo memory forget: unsupported target"
        : "Kilo memory forget: not found"
    }
    // fork_change end
    if (input.added === 0) return "Kilo memory unchanged"
    return `Kilo memory saved: ${input.added} op${input.added === 1 ? "" : "s"}`
  }

  function output(input: {
    action: SaveParams["action"]
    count: number
    added: number
    removed: number
    tokens: number
    status?: MemoryOperations.Result["status"] // fork_change - [fork] forget status rendered below
  }) {
    // fork_change start - [fork] forget always reports its status and explains unsupported digest targets
    const extra =
      input.action === "forget"
        ? [
            `status=${input.status ?? "not_found"}`,
            ...(input.status === "unsupported_target"
              ? ["hint=Session digests are auto-managed and cannot be forgotten; they rotate automatically."]
              : []),
          ]
        : []
    // fork_change end
    return [
      `action=${input.action}`,
      `operationCount=${input.count}`,
      `added=${input.added}`,
      `removed=${input.removed}`,
      `indexTokens=${input.tokens}`,
      ...extra, // fork_change - [fork] append the forget status lines above
    ].join("\n")
  }

  function skipOutput(input: { reason: "out_of_scope" }) {
    return [`reason=${input.reason}`, "user-level memory is not supported yet."].join("\n")
  }
}
