import { MemoryCorrection } from "./correction" // fork_change
import { MemoryFiles } from "./storage/store"
import { MemoryIndexer } from "./recall/indexer"
import { MemoryNotice } from "./memory-notice"
import { MemoryOperations } from "./capture/operations"
import { MemoryPaths } from "./storage/paths"
import { MemoryRecall } from "./recall/recall"
import { MemorySchema } from "./schema"
import { MemoryShared } from "./recall/shared"
import { MemoryToken } from "./recall/token"
import { MemorySlug } from "./slug"

/** Root-bound package facade. External Kilo surfaces should derive root from workspace context first. */
export namespace Memory {
  export type Block = {
    scope: "project"
    text: string
    bytes: number
    estimatedTokens: number
    truncated: boolean
  }

  export type Trigger = "explicit" | "turn-close" | "rebuild"

  export type Apply = {
    root: string
    state: MemorySchema.State
    result: MemoryOperations.Result
    ok: boolean
    detail?: {
      type: "saved"
      message: string
      operationCount: number
      added: number
      removed: number
      sources: string[]
      files: string[]
    }
  }

  export function key(text: string) {
    const slug = MemorySlug.safe(text, { max: MemorySlug.max.record, fallback: "", lower: true })
      .split("_")
      .filter(Boolean)
      .slice(0, MemorySlug.max.parts)
      .join("_")
    return slug || MemorySlug.hash(text, "memory")
  }

  async function injected(input: { root: string; index: MemoryIndexer.Result; sessionID?: string }) {
    return MemoryFiles.queue(input.root, async () => {
      const state = await MemoryFiles.readState(input.root)
      const next = {
        ...state,
        stats: {
          ...state.stats,
          lastInjectedAt: Date.now(),
          lastInjectedBytes: input.index.bytes,
          lastInjectedTokens: input.index.tokens,
          lastInjectedSessionID: input.sessionID ?? null,
        },
      }
      await MemoryFiles.writeState(input.root, next)
      return next
    })
  }

  export async function status(input: { root: string }) {
    const state = await MemoryFiles.readState(input.root)
    const paths = MemoryPaths.files(input.root)
    const index = await MemoryFiles.readIndex(input.root)
    return {
      root: input.root,
      state,
      exists: {
        state: await MemoryFiles.exists(paths.state),
        index: await MemoryFiles.exists(paths.index),
      },
      index: {
        bytes: Buffer.byteLength(index),
        estimatedTokens: MemoryToken.estimate(index),
        preview: index,
      },
    }
  }

  export async function enable(input: { root: string; id?: MemoryPaths.Identity }) {
    return MemoryFiles.queue(input.root, async () => {
      const state = await MemoryFiles.scaffold(input.root, input.id)
      const index = await MemoryIndexer.rebuild({ root: input.root, state })
      return { root: input.root, state, index }
    })
  }

  export async function disable(input: { root: string }) {
    return MemoryFiles.queue(input.root, async () => {
      const state = await MemoryFiles.readState(input.root)
      const next = { ...state, enabled: false }
      await MemoryFiles.writeState(input.root, next)
      return { root: input.root, state: next }
    })
  }

  export async function show(input: { root: string }) {
    return MemoryFiles.show(input.root)
  }

  export async function rebuild(input: { root: string }) {
    const state = await MemoryFiles.readState(input.root)
    const index = await MemoryIndexer.rebuild({ root: input.root, state })
    return { root: input.root, state, index }
  }

  export async function configure(input: {
    root: string
    settings: Partial<Pick<MemorySchema.State, "autoConsolidate" | "verbose" | "dedupe">> // fork_change
  }) {
    return MemoryFiles.queue(input.root, async () => {
      const state = await MemoryFiles.readState(input.root)
      const next = {
        ...state,
        ...(input.settings.autoConsolidate === undefined ? {} : { autoConsolidate: input.settings.autoConsolidate }),
        ...(input.settings.verbose === undefined ? {} : { verbose: input.settings.verbose }),
        ...(input.settings.dedupe === undefined ? {} : { dedupe: input.settings.dedupe }), // fork_change
      }
      await MemoryFiles.writeState(input.root, next)
      return { root: input.root, state: next }
    })
  }

  export async function context(input: { root: string; sessionID?: string; record?: boolean }) {
    const state = await MemoryFiles.readState(input.root)
    const record = input.record ?? true
    if (!state.enabled) {
      return {
        root: input.root,
        state,
        recorded: false,
        blocks: [] as Block[],
        meta: { enabled: state.enabled, estimatedTokens: 0, bytes: 0, truncated: false },
      }
    }

    const paths = MemoryPaths.files(input.root)
    const prior = (await MemoryFiles.exists(paths.index)) ? await MemoryFiles.readIndex(input.root) : undefined
    const expired = prior ? await MemoryFiles.indexExpired(input.root) : true
    const index =
      prior && !MemoryIndexer.stale(prior) && !expired && MemoryIndexer.fresh(prior, state.limits)
        ? prior
        : (await rebuild(input)).index.text
    const capped = MemoryIndexer.cap(index, state.limits.maxProjectIndexBytes)
    const blocks = capped.text.trim()
      ? [
          {
            scope: state.scope,
            text: capped.text,
            bytes: capped.bytes,
            estimatedTokens: capped.tokens,
            truncated: capped.truncated,
          },
        ]
      : []
    const meta = {
      enabled: true,
      estimatedTokens: capped.tokens,
      bytes: capped.bytes,
      truncated: capped.truncated,
    }
    if (!record) return { root: input.root, state, index: capped, recorded: false, blocks, meta }
    const next = await injected({ root: input.root, index: capped, sessionID: input.sessionID })
    return {
      root: input.root,
      state: next,
      index: capped,
      recorded: true,
      blocks,
      meta: blocks.length ? meta : { enabled: true, estimatedTokens: 0, bytes: 0, truncated: false },
    }
  }

  export async function toolEnabled(input: { root: string }) {
    const state = await MemoryFiles.readState(input.root)
    return state.enabled
  }

  // fork_change start - Share apply result handling with planned correction replacements.
  async function complete(input: {
    // fork_change end
    root: string
    ops: MemoryOperations.Op[]
    // fork_change start - Pass trigger and operation result into shared completion handling.
    trigger: Trigger
    result: MemoryOperations.Result
    // fork_change end
  }): Promise<Apply> {
    const written = input.result.written // fork_change - [fork] report what was written, not what was proposed
    // Auto-capture skips a secret-like op and applies the rest. An explicit save whose only effect
    // was rejecting secret content must fail loudly rather than silently drop it; a mixed explicit
    // batch that still applied something keeps the skip as a record.
    // fork_change start - Preserve explicit secret rejection in shared completion handling.
    if (
      input.trigger === "explicit" &&
      input.result.operationCount === 0 &&
      input.result.skipped.some((item) => item.reason === "secret")
    ) {
      // fork_change end
      throw new Error("memory operation rejected secret-like content")
    }
    const state = await MemoryFiles.readState(input.root)
    const ok = MemoryNotice.saved({ added: input.result.added, removed: input.result.removed }) // fork_change
    return {
      root: input.root,
      state,
      result: input.result, // fork_change
      ok,
      ...(ok
        ? {
            detail: {
              type: "saved" as const,
              message: MemoryNotice.message({
                ops: written, // fork_change
                // fork_change start - Use shared result fields when building saved notifications.
                added: input.result.added,
                removed: input.result.removed,
                count: input.result.operationCount,
                // fork_change end
              }),
              // fork_change start - Use shared result fields in the saved detail response.
              operationCount: input.result.operationCount,
              added: input.result.added,
              removed: input.result.removed,
              // fork_change end
              sources: MemoryShared.refs(written), // fork_change
              files: MemoryShared.files(written), // fork_change
            },
          }
        : {}),
    }
  }

  // fork_change start - Share apply result handling with planned correction replacements.
  export async function apply(input: {
    root: string
    ops: MemoryOperations.Op[]
    trigger?: Trigger
    sessionID?: string
    tokens?: number
  }): Promise<Apply> {
    const trigger = input.trigger ?? "explicit"
    const ops = trigger === "explicit" ? input.ops : input.ops.filter((item) => item.action !== "remove")
    const result = await MemoryOperations.apply({ root: input.root, ops, auto: trigger !== "explicit" })
    return complete({ root: input.root, ops, trigger, result })
  }
  // fork_change end

  export async function forget(input: { root: string; query: string; sessionID?: string }) {
    return apply({ ...input, ops: [{ action: "remove", query: input.query }] })
  }

  // fork_change start - [fork] A key or id of an existing record rewrites it in place; otherwise the add lands at its own file and section.
  async function write(input: { root: string; add: MemoryOperations.Add; strict: boolean }) {
    const result = await MemoryOperations.write({
      root: input.root,
      query: input.add.key,
      add: input.add,
      strict: input.strict,
    })
    return complete({ root: input.root, ops: [input.add], trigger: "explicit", result })
  }
  // fork_change end

  export async function remember(input: {
    root: string
    text: string
    key?: string
    file?: MemorySchema.Source
    section?: string
    sessionID?: string
  }) {
    // fork_change start - [fork] Route through the shared in-place write.
    return write({
      root: input.root,
      strict: input.key !== undefined,
      add: {
        action: "add",
        file: input.file,
        section: input.section,
        key: input.key ?? key(input.text),
        text: input.text,
      },
    })
    // fork_change end
  }

  export async function correct(input: { root: string; text: string; key?: string; sessionID?: string }) {
    // fork_change start - Rewrite the uniquely matched record when saving a correction; without a match it becomes a project constraint.
    return write({
      root: input.root,
      strict: input.key !== undefined,
      add: {
        action: "add",
        file: MemoryCorrection.home.file,
        section: MemoryCorrection.home.section,
        key: input.key ?? key(input.text),
        text: input.text,
      },
    })
    // fork_change end
  }

  export async function purge(input: { root: string }) {
    if (!(await MemoryFiles.owned(input.root))) {
      const exists = await MemoryFiles.exists(input.root)
      if (!exists) return { root: input.root, purged: false, state: MemorySchema.missing() }
      throw new Error(`refusing to purge unowned memory root: ${input.root}`)
    }
    return MemoryFiles.queue(input.root, async () => {
      const purged = await MemoryFiles.purge(input.root)
      return { root: input.root, purged, state: MemorySchema.missing() }
    })
  }

  export async function recall(input: { root: string; query: string; sessionID?: string }) {
    const state = await MemoryFiles.readState(input.root)
    if (!state.enabled) return { root: input.root, state }
    const result = await MemoryRecall.search({
      root: input.root,
      query: input.query,
      state,
      currentSessionID: input.sessionID,
    })
    const hits = result?.hits ?? []
    const files = [...new Set(hits.map((hit) => hit.source))]
    const topics = [...new Set(hits.flatMap((hit) => (hit.topics?.length ? hit.topics : [hit.kind])))]
    return { root: input.root, state, result, hits, files, topics }
  }

  export async function recordSession(input: {
    root: string
    sessionID: string
    topic?: string
    summary: string
    time?: number
    tokens?: number
    fallback?: boolean
  }) {
    return MemoryFiles.queue(input.root, async () => {
      const state = await MemoryFiles.readState(input.root)
      if (!state.enabled) return { root: input.root, state, skipped: true, reason: "memory_disabled" as const }
      await MemoryFiles.writeSession(input.root, {
        sessionID: input.sessionID,
        topic: input.topic,
        summary: input.summary,
        max: MemorySchema.maxStoredDigestSummary,
        time: input.time,
        fallback: input.fallback,
      })
      await MemoryFiles.pruneSessions(input.root, state.limits.maxSessionFiles)
      const index = await MemoryIndexer.rebuild({ root: input.root, state })
      return { root: input.root, state, skipped: false as const, index }
    })
  }
}
