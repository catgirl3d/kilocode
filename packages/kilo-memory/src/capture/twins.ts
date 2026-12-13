// fork_change - new file
import { MemoryLog } from "../effect/log"
import { MemoryRecall } from "../recall/recall"
import { MemorySchema } from "../schema"
import { MemoryFiles } from "../storage/store"
import { MemoryOperations } from "./operations"
import type { CaptureSourceItem } from "./outcome"
import type { CaptureSkip } from "./parse"
import type { MemoryReport } from "./report"

export namespace MemoryTwins {
  export const pickPrompt = [
    "You find existing project-memory records that may state the same fact or rule as proposed records.",
    "You see only the keys of the existing records, grouped by file and section.",
    "For each proposed record, return up to 3 existing keys whose record plausibly states the same fact or rule, or an empty list if none does.",
    "Prefer recall: include a key when it is plausibly the same; a later step reads the full records and decides.",
    'Return JSON only: {"matches": {"<proposed key>": ["existing_key", ...]}}',
  ].join("\n")

  export const decidePrompt = [
    "You decide whether one proposed project-memory record repeats an existing record that a search found.",
    "Compare meaning, not wording: the same fact or rule written in other words, under another key, or with more or less detail is the same record.",
    "First judge each found record on its own:",
    "- same: it states the proposal's main fact or rule;",
    "- related: same topic, but it states a different fact or rule;",
    "- different: unrelated.",
    "Then choose one action:",
    "- skip: only when a same record already states every fact, rule, command, and condition in the proposal that matters. If the proposal has anything that matters that the record lacks, choose rewrite instead.",
    "- rewrite: a same record exists, but the proposal corrects it or adds a detail worth keeping. Return that record's key and one concise merged value that keeps what is still true.",
    "- new: no found record is same. Related records are not enough, even on the same topic.",
    'Return JSON only: {"records": {"<key>": "same" | "related" | "different"}, "action": "skip" | "rewrite" | "new", "key": "existing key for skip or rewrite", "value": "merged value for rewrite"}',
    "Keep the language of the records. Keep code, paths, commands, and identifiers verbatim.",
  ].join("\n")

  export const maxMerged = 800

  type Twin = {
    id: string
    file: MemorySchema.Source
    section: string
    key: string
    value: string
  }

  type Run = (call: { system: string; prompt: string }) => Promise<{ text: string; tokens: number }>
  type Step = "search" | "pick" | "decide"

  function record(input: CaptureSourceItem): Twin | undefined {
    if (!input.file || !input.section || !input.key) return undefined
    const prefix = `${input.key} `
    return {
      id: input.id,
      file: input.file,
      section: input.section,
      key: input.key,
      value: input.text.startsWith(prefix) ? input.text.slice(prefix.length) : input.text,
    }
  }

  function maps(items: CaptureSourceItem[]) {
    const ids = new Map<string, Twin[]>()
    const keys = new Map<string, Twin[]>()
    const records: Twin[] = []
    for (const item of items) {
      const current = record(item)
      if (!current) continue
      const id = MemoryFiles.inventoryKey(current)
      ids.set(id, [...(ids.get(id) ?? []), current])
      keys.set(current.key, [...(keys.get(current.key) ?? []), current])
      records.push(current)
    }
    return { ids, keys, records }
  }

  function json(input: string, step: Step) {
    const clean = input
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim()
    const start = clean.indexOf("{")
    const end = clean.lastIndexOf("}")
    if (start < 0 || end < start) {
      MemoryLog.warn("memory dedupe call failed", { step, reason: "invalid JSON" })
      return undefined
    }
    try {
      return JSON.parse(clean.slice(start, end + 1)) as unknown
    } catch (error) {
      MemoryLog.warn("memory dedupe call failed", {
        step,
        reason: reason(error),
      })
      return undefined
    }
  }

  function object(input: unknown): input is Record<string, unknown> {
    return typeof input === "object" && input !== null && !Array.isArray(input)
  }

  function reason(input: unknown) {
    try {
      if (input instanceof Error) return input.message
      return String(input)
    } catch {
      return "unknown error"
    }
  }

  async function call(input: { run: Run; system: string; prompt: string; step: Step }) {
    try {
      return await input.run({ system: input.system, prompt: input.prompt })
    } catch (error) {
      MemoryLog.warn("memory dedupe call failed", { step: input.step, reason: reason(error) })
      return undefined
    }
  }

  function index(records: Twin[]) {
    const groups = new Map<string, string[]>()
    for (const item of records) {
      const group = `${item.file} / ${item.section}`
      groups.set(group, [...(groups.get(group) ?? []), item.key])
    }
    return [...groups.entries()].map(([group, keys]) => [`### ${group}`, ...keys].join("\n")).join("\n\n")
  }

  function proposed(ops: MemoryOperations.Add[]) {
    return ops.map((item) => `- ${item.key} :: ${item.text}`).join("\n")
  }

  function picked(input: { value: unknown; keys: Map<string, Twin[]>; present: boolean }) {
    if (!input.present || input.value === undefined) return []
    if (!Array.isArray(input.value) || !input.value.every((item) => typeof item === "string")) {
      MemoryLog.warn("memory dedupe call failed", { step: "pick", reason: "invalid response shape" })
      return []
    }
    return input.value.slice(0, 3).flatMap((key) => input.keys.get(key) ?? [])
  }

  function union(left: Twin[], right: Twin[]) {
    const found = new Set<string>()
    return [...left, ...right].filter((item) => {
      if (found.has(item.id)) return false
      found.add(item.id)
      return true
    })
  }

  function decision(input: { key: unknown; records: unknown; action: unknown; value: unknown }) {
    if (!object(input.records) || typeof input.key !== "string") return undefined
    return { key: input.key, records: input.records, action: input.action, value: input.value }
  }

  export async function resolve(input: {
    root: string
    state: MemorySchema.State
    ops: MemoryOperations.Op[]
    items: CaptureSourceItem[]
    run: (call: { system: string; prompt: string }) => Promise<{ text: string; tokens: number }>
    signal?: AbortSignal
  }): Promise<{ ops: MemoryOperations.Op[]; skipped: CaptureSkip[]; tokens: number; pick?: MemoryReport.Pick }> {
    const mapsBy = maps(input.items)
    const existing = new Set(input.items.map((item) => item.id))
    const records = mapsBy.records
    const candidates = input.ops.flatMap((item, index) => {
      if (item.action !== "add" || (item.file && existing.has(MemoryOperations.id(item)))) return []
      return [{ item, index }]
    })
    if (candidates.length === 0 || records.length === 0 || input.signal?.aborted) {
      return { ops: input.ops, skipped: [], tokens: 0 }
    }

    const slots = new Map<string, number>()
    for (const [index, item] of input.ops.entries()) {
      if (item.action !== "add" || !item.file || !existing.has(MemoryOperations.id(item))) continue
      const id = MemoryOperations.id(item)
      slots.set(id, index)
      const target = records.find((item) => item.id === id)
      if (target) target.value = item.text
    }

    const lexical: Twin[][] = []
    for (const candidate of candidates) {
      try {
        const result = await MemoryRecall.search({
          root: input.root,
          state: input.state,
          query: `${candidate.item.key} ${candidate.item.text}`,
          limit: 5,
          maxBytes: 20_000,
          mode: "search",
        })
        const found =
          result?.hits.flatMap((hit) => {
            if (hit.type !== "typed" || !hit.memory_id) return []
            return mapsBy.ids.get(hit.memory_id) ?? []
          }) ?? []
        lexical.push(union(found, []))
      } catch (error) {
        lexical.push([])
        MemoryLog.warn("memory dedupe call failed", { step: "search", reason: reason(error) })
      }
    }

    const pickedRecords = candidates.map(() => [] as Twin[])
    const keys = index(records)
    const bytes = Buffer.byteLength(keys)
    const budget = input.state.limits.maxConsolidationInputBytes
    const pick = !input.signal?.aborted && bytes > budget ? { status: "budget" as const, bytes, budget } : undefined
    let tokens = 0
    if (!input.signal?.aborted && bytes <= budget) {
      const result = await call({
        run: input.run,
        step: "pick",
        system: pickPrompt,
        prompt: ["Existing keys:", keys, "", "Proposed records:", proposed(candidates.map((item) => item.item))].join(
          "\n",
        ),
      })
      if (result) {
        tokens += result.tokens
        const parsed = json(result.text, "pick")
        if (parsed !== undefined && object(parsed) && object(parsed.matches)) {
          for (const [index, candidate] of candidates.entries()) {
            pickedRecords[index] = picked({
              value: parsed.matches[candidate.item.key],
              keys: mapsBy.keys,
              present: Object.prototype.hasOwnProperty.call(parsed.matches, candidate.item.key),
            })
          }
        } else if (parsed !== undefined) {
          MemoryLog.warn("memory dedupe call failed", { step: "pick", reason: "invalid response shape" })
        }
      }
    }

    const ops = [...input.ops]
    const removed = new Set<number>()
    const skipped: CaptureSkip[] = []
    for (const [index, candidate] of candidates.entries()) {
      const found = union(lexical[index] ?? [], pickedRecords[index] ?? [])
      if (found.length === 0) continue
      if (input.signal?.aborted) break
      const result = await call({
        run: input.run,
        step: "decide",
        system: decidePrompt,
        prompt: [
          "Proposed record:",
          `- ${candidate.item.key} :: ${candidate.item.text}`,
          "",
          "Records found by search:",
          ...found.map((item) => `- ${item.key} :: ${item.value}`),
        ].join("\n"),
      })
      if (!result) continue
      tokens += result.tokens
      const parsed = json(result.text, "decide")
      if (!object(parsed)) {
        if (parsed === undefined) continue
        MemoryLog.warn("memory dedupe call failed", { step: "decide", reason: "invalid response shape" })
        continue
      }
      if (parsed.action !== "skip" && parsed.action !== "rewrite" && parsed.action !== "new") {
        MemoryLog.warn("memory dedupe call failed", { step: "decide", reason: "invalid response shape" })
        continue
      }
      if (parsed.action === "new") continue
      const value = decision({ key: parsed.key, records: parsed.records, action: parsed.action, value: parsed.value })
      if (!value) {
        MemoryLog.warn("memory dedupe call failed", { step: "decide", reason: "invalid response shape" })
        continue
      }
      const target = found.find((item) => item.key === value.key)
      if (!target || value.records[target.key] !== "same") continue
      if (value.action === "skip") {
        removed.add(candidate.index)
        skipped.push({
          reason: "duplicate",
          text: candidate.item.text,
          duplicateOf: target.id,
          file: target.file,
          section: target.section,
        })
        continue
      }
      if (value.action !== "rewrite") continue
      const merged = typeof value.value === "string" ? value.value : undefined
      if (merged === undefined || merged.trim().length === 0) {
        MemoryLog.warn("memory dedupe call failed", { step: "decide", reason: "invalid response shape" })
        continue
      }
      if (merged.length > maxMerged) {
        MemoryLog.warn("memory dedupe call failed", { step: "decide", reason: "merged value over 800 characters" })
        continue
      }
      if (
        MemoryOperations.id({
          action: "add",
          file: target.file,
          section: target.section,
          key: target.key,
          text: merged,
        }) !== target.id
      ) {
        continue
      }
      if (mapsBy.keys.get(target.key)?.length !== 1) continue
      const slot = slots.get(target.id)
      ops[slot ?? candidate.index] = {
        action: "add",
        file: target.file,
        section: target.section,
        key: target.key,
        text: merged,
      }
      if (slot !== undefined) removed.add(candidate.index)
      else slots.set(target.id, candidate.index)
      target.value = merged
    }
    return {
      ops: ops.filter((_, index) => !removed.has(index)),
      skipped,
      tokens,
      ...(pick && !input.signal?.aborted ? { pick } : {}),
    }
  }
}
