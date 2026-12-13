import { Cause, Effect } from "effect"
import {
  cap,
  capturePlan,
  digestPrompt,
  digestSchema,
  duplicateOps,
  errorReason,
  evidence,
  fallbackDigest,
  guardReason,
  hasSubstantialDiff,
  hasUserEdit,
  mergeOps,
  notice,
  parseDigest,
  parseJson,
  parseOps,
  salvageTyped,
  summarize,
  summarizeDiffs,
  TRANSIENT,
  typedPrompt,
  usage,
  verifySkips,
  type CaptureReason,
  type CaptureSkip,
  type CaptureSourceItem,
} from "../capture/capture"
import { MemoryDigest } from "../capture/digest"
import { MemoryOperations } from "../capture/operations"
import { MemoryRedact } from "../capture/redact"
import { MemoryReport } from "../capture/report" // fork_change
import { MemoryTwins } from "../capture/twins" // fork_change
import { MemorySchema } from "../schema"
import { MemoryShared } from "../recall/shared"
import { MemoryEvents } from "./events"
import { MemoryLog } from "./log"
import type { MemoryPorts } from "./ports"
import { MemoryService } from "./service"
import { MemoryTimers } from "./timers"

const MESSAGE_WINDOW = 24
const FALLBACK_RETRY_MS = 60_000

/** Heuristic: an assistant answer that mostly restates injected instructions/source files is not
 * durable project memory and should not be consolidated. */
function provenance(input: { assistant: string }) {
  const assistant = input.assistant.trim()
  const markers = [/\bsystem\s*\/\s*developer\b/gi, /\bagents\.md\b/gi, /\bclaude\.md\b/gi].reduce(
    (sum, item) => sum + (assistant.match(item)?.length ?? 0),
    0,
  )
  const list = assistant.split("\n").filter((line) => /^\s*[-*]\s+\S/.test(line)).length
  return markers >= 4 || (markers >= 3 && list >= 2)
}

/** When the turn actually edited an instruction/docs file, an assistant answer that names AGENTS.md /
 * CLAUDE.md many times is real work on that file — not a restatement of injected context — so the
 * provenance suppressor must not fire. */
function editsInstructionDocs(diffs: { file?: string }[]) {
  return diffs.some((item) => {
    const file = item.file ?? ""
    return /(^|\/)(AGENTS\.md|CLAUDE\.md)$/i.test(file) || /(^|\/)docs?\//i.test(file)
  })
}

function typedExisting(memory: MemoryService.Interface, root: string) {
  return memory.sources({ root }).pipe(
    Effect.map((sources) => {
      const blocks = MemorySchema.Sources.map((file) => {
        const body = sources[file].trim()
        if (!body) return ""
        return [`### source ${file}`, body].join("\n")
      })
      return blocks.filter(Boolean).join("\n")
    }),
  )
}

function itemSource(file: MemorySchema.Source, text: string): CaptureSourceItem[] {
  return MemoryShared.source({ file, text })
}

function typedItems(memory: MemoryService.Interface, root: string) {
  return memory
    .sources({ root })
    .pipe(Effect.map((sources) => MemorySchema.Sources.flatMap((file) => itemSource(file, sources[file]))))
}

export namespace MemoryCapture {
  export const turn = Effect.fn("MemoryCapture.turn")(function* (input: {
    root: string
    sessionID: string
    session: MemoryPorts.SessionPort
    model: MemoryPorts.ModelPort
    reason?: CaptureReason
    bypassInterval?: boolean
    memoryModel?: string
  }) {
    const root = input.root
    // Acquire first (sync, cannot fail) so the matching `release` in the finalizer below always pairs
    // with this acquire regardless of where the turn exits.
    const signal = MemoryTimers.signal(root)
    const memory = yield* MemoryService.Service
    yield* memory.prepare({ root })
    const state = yield* memory.state({ root })
    const reported = new Set<string>()
    const fail = (reason: string, detail?: string) =>
      Effect.promise(async () => {
        const safe = MemoryRedact.text(reason)
        if (reported.has(safe)) return
        reported.add(safe)
        if (reason === TRANSIENT)
          MemoryLog.warn("memory capture transient failure", {
            reason: safe,
            detail: MemoryShared.brief(MemoryRedact.text(detail ?? safe), 160),
          })
        await MemoryEvents.publish({
          event: "error",
          payload: MemoryEvents.status({
            root,
            state,
            phase: "error",
            reason: safe,
            sessionID: input.sessionID,
          }),
        })
      })
    const skip = (reason: string, opts?: { idleFlush?: boolean; capture?: MemoryReport.Outcome }) => // fork_change
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          MemoryEvents.publish({
            event: "status",
            payload: MemoryEvents.status({
              root,
              state,
              phase: "skipped",
              reason,
              sessionID: input.sessionID,
              ...(opts?.capture ? { capture: opts.capture } : {}), // fork_change
            }),
          }),
        )
        return { root, skipped: true as const, reason, idleFlush: opts?.idleFlush === true }
      })
    if (!state.enabled || !state.capture.turnClose) return yield* skip("disabled")
    const now = Date.now()
    const view = yield* input.session.readTurn({ sessionID: input.sessionID, window: MESSAGE_WINDOW })
    if (!view) return yield* skip("no_turn")
    if (input.bypassInterval && state.stats.lastConsolidatedMessageID === view.lastAssistantID)
      return yield* skip("no_new_content")
    const user = view.user
    const assistant = view.assistant
    const recent = view.recent
    const summary = summarize({ user, assistant, max: state.limits.maxSessionLineChars })
    const diffs = view.diffs
    const changed = summarizeDiffs(diffs)
    const substantial = hasSubstantialDiff(diffs)
    const edited = hasUserEdit(diffs)
    const completed = !input.reason || input.reason === "completed"
    // Echo = short lookup answered from memory with no file changes. Long recall-assisted answers
    // (research, investigations) carry new content and must still be digested.
    const echo = !edited && assistant.length < 1200 && view.recalledMemory
    // Echo gates the digest only. Typed capture is bounded by the interval throttle, and the typed
    // prompt is the language-agnostic content filter for lookup/correction turns.
    const sourced = provenance({ assistant }) && !editsInstructionDocs(diffs)
    const session = completed && !echo && Boolean(summary)
    const prior = session
      ? yield* memory.session({ root, sessionID: input.sessionID, max: state.limits.maxSessionLineChars })
      : undefined
    const time = prior?.time ? Date.parse(prior.time) || 0 : 0
    // Retry fallback stubs soon, but not every close while the model is failing.
    const priorTime = prior?.fallback ? (now - time >= FALLBACK_RETRY_MS ? 0 : time) : time
    const plan = capturePlan({
      reason: input.reason,
      summary,
      echo,
      substantial,
      edited,
      priorTime,
      now,
      minIntervalMs: state.capture.minIntervalMs,
      lastTypedConsolidationAt: state.stats.lastTypedConsolidationAt,
      bypassInterval: input.bypassInterval,
      autoConsolidate: state.autoConsolidate,
    })
    const digestDue = plan.digestDue
    const typedCall = plan.typedCall
    const fallback = MemoryRedact.text(
      fallbackDigest({
        prior: prior?.fallback ? undefined : prior?.summary,
        summary,
        max: state.limits.maxSessionLineChars,
      }),
    )
    const safe = MemoryDigest.empty(fallback) ? "" : fallback

    if (plan.skipReason) {
      // Interrupted/error close: record the non-LLM fallback digest (zero model cost) tagged with the
      // close reason so an aborted turn still leaves a trace instead of a stale digest.
      if (plan.fallbackDigest && safe) {
        yield* memory.recordSession({
          root,
          sessionID: input.sessionID,
          topic: "",
          summary: safe,
          time: now,
          tokens: 0,
          fallback: true,
        })
      }
      return yield* skip(plan.skipReason, plan.idleFlush ? { idleFlush: true } : undefined)
    }
    // fork_change start - publish a live outcome only for typed capture
    const checking = typedCall
      ? MemoryReport.build({
          sessionID: input.sessionID,
          messageID: view.lastAssistantID,
          at: now,
          status: "checking",
          tokens: 0,
        })
      : undefined
    if (checking) MemoryReport.begin({ root, sessionID: input.sessionID, messageID: view.lastAssistantID })
    // fork_change end
    yield* Effect.promise(() =>
      MemoryEvents.publish({
        event: "status",
        // fork_change start - carry the typed checking outcome
        payload: MemoryEvents.status({
          root,
          state,
          phase: "checking",
          sessionID: input.sessionID,
          ...(checking ? { capture: checking } : {}),
        }),
        // fork_change end
      }),
    )

    const model =
      digestDue || typedCall
        ? (
            yield* input.model.resolve({
              configured: input.memoryModel,
              session: view.sessionModel,
            })
          ).handle
        : undefined
    const digestEffect = digestDue
      ? Effect.gen(function* () {
          const body = cap(
            evidence([
              { title: "latest_user", body: user },
              { title: "latest_assistant", body: assistant || "(no assistant text)" },
              { title: "diff_summary", body: changed || "(none)" },
              ...(prior?.summary && !prior.fallback ? [{ title: "previous_digest", body: prior.summary }] : []),
              { title: "max_characters", body: String(MemorySchema.maxStoredDigestSummary) },
            ]),
            state.limits.maxConsolidationInputBytes,
          )
          const result = yield* Effect.tryPromise({
            try: () =>
              input.model.run({
                handle: model!,
                sessionID: input.sessionID,
                system: digestPrompt,
                prompt: body,
                timeoutMs: state.capture.timeoutMs,
                signal,
              }),
            catch: (error) => error,
          }).pipe(
            Effect.map((result) => ({ ok: true as const, result })),
            Effect.catch((err: unknown) =>
              Effect.gen(function* () {
                if (signal.aborted) return { ok: false as const, reason: "cancelled" }
                const raw = errorReason(err)
                const reason = MemoryRedact.text(guardReason(err) ?? raw)
                yield* fail(reason, raw)
                return { ok: false as const, reason }
              }),
            ),
          )
          if (!result.ok) {
            return {
              topic: "",
              summary: safe,
              tokens: 0,
              reason: result.reason,
            }
          }
          const parsed = yield* Effect.try({
            try: () => parseJson(digestSchema, result.result.text),
            catch: (error) => error,
          }).pipe(
            Effect.catch(() =>
              Effect.gen(function* () {
                yield* fail("digest parse_error")
                return undefined
              }),
            ),
          )
          if (!parsed) {
            return { topic: "", summary: safe, tokens: usage(result.result.usage), reason: "parse_error" }
          }
          const raw = MemoryRedact.text(parsed.summary)
          const parsedDigest = parseDigest(
            {
              ...parsed,
              topic: MemoryRedact.text(parsed.topic),
              summary: raw,
            },
            fallback,
            MemorySchema.maxStoredDigestSummary,
          )
          if (/^\s*User:\s/.test(raw) && /\bResult:\s/.test(raw)) {
            return { topic: "", summary: safe, tokens: usage(result.result.usage), reason: "template_echo" }
          }
          if (!raw.trim() && parsedDigest.summary) {
            return { topic: "", summary: safe, tokens: usage(result.result.usage), reason: "empty_digest" }
          }
          return {
            topic: parsedDigest.topic,
            summary: parsedDigest.summary,
            tokens: usage(result.result.usage),
            reason: undefined as string | undefined,
          }
        })
      : Effect.succeed({
          topic: "",
          summary: "",
          tokens: 0,
          reason: undefined as string | undefined,
        })
    const typedEffect = typedCall
      ? Effect.gen(function* () {
          if (sourced) {
            return {
              ops: [] as MemoryOperations.Op[],
              tokens: 0,
              fallback: false,
              reason: undefined as string | undefined,
              skipped: [
                {
                  reason: "out_of_scope" as const,
                  text: "Instruction/source provenance answers are not durable project memory.",
                },
              ] satisfies CaptureSkip[],
              existingKeys: [] as string[],
              pick: undefined, // fork_change
            }
          }
          const existing = yield* typedExisting(memory, root)
          const items = yield* typedItems(memory, root)
          // Exact existing entry ids + keys, for reconciling auto removes/supersedes downstream.
          const inventoryKeys = [...new Set(items.flatMap((item) => [item.id, ...(item.key ? [item.key] : [])]))]
          const sessions = yield* memory.recent({
            root,
            limit: state.limits.maxSessionFiles,
            max: state.limits.maxSessionLineChars,
          })
          // Dedup context (existing_memory + recent_memory_digests) leads the transcript fields so tail
          // truncation by cap() sheds the assistant/diff bulk first — the model keeps the memory it must
          // not re-save even as stored memory grows.
          const body = cap(
            evidence([
              { title: "close_reason", body: input.reason ?? "completed" },
              { title: "latest_user", body: user },
              { title: "existing_memory", body: existing },
              {
                title: "recent_memory_digests",
                body: sessions
                  .map((item) => `${item.file} session=${item.id} ${item.time} :: ${item.summary}`)
                  .join("\n"),
              },
              { title: "latest_assistant", body: assistant || "(no assistant text)" },
              { title: "diff_summary", body: changed || "(none)" },
              { title: "recent_session_context", body: recent },
            ]),
            state.limits.maxConsolidationInputBytes,
          )
          const result = yield* Effect.tryPromise({
            try: () =>
              input.model.run({
                handle: model!,
                sessionID: input.sessionID,
                system: typedPrompt,
                prompt: body,
                timeoutMs: state.capture.timeoutMs,
                signal,
              }),
            catch: (error) => error,
          }).pipe(
            Effect.map((result) => ({ ok: true as const, result })),
            Effect.catch((err: unknown) =>
              Effect.gen(function* () {
                if (signal.aborted) return { ok: false as const, reason: "cancelled" }
                const raw = errorReason(err)
                const reason = MemoryRedact.text(guardReason(err) ?? raw)
                yield* fail(reason, raw)
                return { ok: false as const, reason }
              }),
            ),
          )
          if (!result.ok) {
            return {
              ops: [] as MemoryOperations.Op[],
              tokens: 0,
              fallback: true,
              reason: result.reason,
              skipped: [] as CaptureSkip[],
              existingKeys: inventoryKeys,
              pick: undefined, // fork_change
            }
          }
          const parsed = yield* Effect.try({
            try: () => salvageTyped(result.result.text),
            catch: (error) => error,
          }).pipe(
            Effect.catch(() =>
              Effect.gen(function* () {
                yield* fail("consolidate parse_error")
                return undefined
              }),
            ),
          )
          if (!parsed) {
            return {
              ops: [] as MemoryOperations.Op[],
              tokens: usage(result.result.usage),
              fallback: true,
              reason: "parse_error",
              skipped: [] as CaptureSkip[],
              existingKeys: inventoryKeys,
              pick: undefined, // fork_change
            }
          }
          const verified = verifySkips({ skipped: parsed.skipped, items })
          const deduped = duplicateOps({ ops: parseOps(parsed), skipped: verified.skipped, items })
          // fork_change start - [fork] search memory before writing; merge into an existing record
          const twins = state.dedupe
            ? yield* Effect.promise(() =>
                MemoryTwins.resolve({
                  root,
                  state,
                  ops: deduped.ops,
                  items,
                  signal,
                  run: async (call) => {
                    const out = await input.model.run({
                      handle: model!,
                      sessionID: input.sessionID,
                      system: call.system,
                      prompt: call.prompt,
                      timeoutMs: state.capture.timeoutMs,
                      signal,
                    })
                    return { text: out.text, tokens: usage(out.usage) }
                  },
                }),
              )
            : undefined
          const final = twins
            ? duplicateOps({ ops: twins.ops, skipped: [...deduped.skipped, ...twins.skipped], items })
            : deduped
          // fork_change end
          return {
            ops: final.ops, // fork_change
            tokens: usage(result.result.usage) + (twins?.tokens ?? 0), // fork_change
            fallback: false,
            reason: undefined as string | undefined,
            skipped: final.skipped, // fork_change
            existingKeys: inventoryKeys,
            pick: twins?.pick, // fork_change
          }
        })
      : Effect.succeed({
          ops: [] as MemoryOperations.Op[],
          tokens: 0,
          fallback: false,
          reason: undefined as string | undefined,
          skipped: [] as CaptureSkip[],
          existingKeys: [] as string[],
          pick: undefined, // fork_change
        })
    // Digest and typed consolidation are independent model calls; run them concurrently.
    const [digest, generated] = yield* Effect.all([digestEffect, typedEffect], { concurrency: 2 })
    // fork_change start - publish a live-only cancelled terminal outcome
    if (signal.aborted) {
      const capture = typedCall
        ? MemoryReport.build({
            sessionID: input.sessionID,
            messageID: view.lastAssistantID,
            at: now,
            status: "cancelled",
            tokens: generated.tokens,
          })
        : undefined
      const result = yield* skip("cancelled", capture ? { capture } : undefined)
      if (capture) MemoryReport.clear(input.sessionID)
      return result
    }
    // fork_change end
    if (digest.summary) {
      yield* memory.recordSession({
        root,
        sessionID: input.sessionID,
        topic: digest.topic,
        summary: digest.summary,
        time: now,
        tokens: digest.tokens,
        fallback: Boolean(digest.reason),
      })
    }
    // Apply adds only: a same-key add supersedes/updates an existing fact in place. reconcile also
    // surfaces exact-key auto-removes, but V0 keeps hard removes explicit-only — auto-capture never
    // deletes memory it merely paraphrased (or wrongly flags), so reconciled.removes is not applied.
    const reconciled = MemoryOperations.reconcile({ ops: mergeOps(generated.ops), keys: generated.existingKeys })
    const ops = reconciled.ops.slice(0, state.capture.maxOpsPerRun)
    const project =
      ops.length > 0 ? yield* memory.apply({ root, ops, trigger: "turn-close", tokens: generated.tokens }) : undefined
    const applied: CaptureSkip[] = [...generated.skipped, ...(project?.skipped ?? [])]
    const count = project?.operationCount ?? 0
    const tokens = digest.tokens + generated.tokens
    if (!digest.summary && !typedCall && count === 0) return yield* skip("no_ops")
    if (digestDue || typedCall || count > 0) {
      yield* memory.commit({
        root,
        now,
        messageID: view.lastAssistantID,
        tokens,
        count,
        digest: Boolean(digest.summary),
        typed: typedCall && !generated.fallback,
      })
    }
    const updated = yield* memory.state({ root })
    const index = project?.index ?? (yield* memory.index({ root }))
    const detail = typedCall
      ? notice({
          count,
          ops: project?.written ?? [], // fork_change - [fork] name what was written, not what was proposed
          skipped: applied, // fork_change
          tokens: generated.tokens, // fork_change
        }) // fork_change
      : undefined // fork_change
    // fork_change start - persist the terminal typed outcome before publishing it
    const capture = typedCall
      ? MemoryReport.build({
          sessionID: input.sessionID,
          messageID: view.lastAssistantID,
          at: now,
          status: generated.fallback ? "error" : "done",
    // fork_change end
          written: project?.written, // fork_change
          skipped: applied,
          pick: generated.pick, // fork_change
          error: generated.fallback ? generated.reason : undefined, // fork_change
          tokens: generated.tokens,
        })
      : undefined
    // fork_change start - report persistence is best effort after the memory commit
    if (capture)
      yield* Effect.promise(() => MemoryReport.record(root, capture)).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
          return Effect.sync(() =>
            MemoryLog.warn("memory capture report write failed", {
              err: errorReason(Cause.squash(cause)),
            }),
          )
        }),
      )
    // fork_change end
    yield* Effect.promise(() =>
      MemoryEvents.publish({
        event: "status",
        payload: MemoryEvents.status({
          root,
          state: updated,
          index,
          phase: "idle",
          sessionID: input.sessionID,
          consolidation: { trigger: "turn-close", operationCount: count, cost: 0, tokens },
          ...(detail ? { detail } : {}),
          ...(capture ? { capture } : {}), // fork_change
        }),
      }),
    )
    if (capture) MemoryReport.clear(input.sessionID) // fork_change
    return { root, skipped: false as const, operationCount: count, tokens }
  },
  // Release the per-root abort controller acquired at the top once the turn settles (any exit path).
  (effect, input) => effect.pipe(Effect.ensuring(Effect.sync(() => MemoryTimers.release(input.root)))))

  export function report(cause: Cause.Cause<unknown>) {
    // Brief message only: API errors carry response headers/bodies that would flood the host log.
    const err = Cause.squash(cause)
    MemoryLog.warn("memory capture failed", {
      err: MemoryRedact.text(err instanceof Error ? err.message : String(err)).slice(0, 200),
    })
  }
}
