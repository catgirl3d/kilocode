// fork_change - new file
import { MemorySchema } from "./schema"
import { MemorySlug } from "./slug"

/** Fork-owned record targeting (startup-index id aliases, id-shaped keys) and the legacy corrections render budget. */
export namespace MemoryCorrection {
  /** Where a correction without a target lands; corrections.md is legacy and receives no new records. */
  export const home = { file: "project.md", section: "Constraints" } as const

  /** True when the query is the form the startup index prints for this canonical id (MemoryIndexFormat.record). */
  export function indexed(id: string, query: string) {
    const slug = MemorySlug.safe(id, { max: MemorySlug.max.record, fallback: "memory" })
    return slug.toLowerCase() === query.trim().toLowerCase()
  }

  /** True when a key looks like a record id (colon or startup-index form) rather than a plain key. */
  export function shaped(query: string) {
    const text = query.trim().toLowerCase()
    return MemorySchema.Sources.some((source) => text.startsWith(`${source}:`) || text.startsWith(`${source}_`))
  }

  /** Legacy corrections may take at most this share of the startup index, in full, newest first. */
  export const share = 0.25

  /** Keep whole records in order while they fit the byte budget; report how many were left out. */
  export function fit(records: string[], budget: number) {
    const kept: string[] = []
    let left = budget
    for (const record of records) {
      const size = Buffer.byteLength(record) + 1
      if (size > left) break
      kept.push(record)
      left -= size
    }
    return { kept, omitted: records.length - kept.length }
  }

  /** Whole records within the budget; when some are left out, the pointer naming them fits the same budget. */
  function cut(records: string[], budget: number, pointer: (omitted: number) => string) {
    const whole = fit(records, budget)
    if (whole.omitted === 0) return { kept: whole.kept, tail: [] }
    // Size the pointer for the largest possible count, so the final one never outgrows its reserved room.
    const room = budget - Buffer.byteLength(pointer(records.length)) - 1
    if (room < 0) return { kept: [], tail: [] }
    const part = fit(records, room)
    return { kept: part.kept, tail: [pointer(part.omitted)] }
  }

  /** Legacy correction records within the budget, led by their precedence rule whenever at least one fits beside it. */
  export function legacy(records: string[], budget: number, pointer: (omitted: number) => string, rule?: string) {
    if (rule) {
      const led = cut(records, budget - Buffer.byteLength(rule) - 1, pointer)
      if (led.kept.length > 0) return [rule, ...led.kept, ...led.tail]
    }
    const out = cut(records, budget, pointer)
    return [...out.kept, ...out.tail]
  }

  /** Legacy corrections were overlays on other records; the index says so instead of leaving the agent to guess. Record dates are file times, so the rule cannot rely on them. */
  export const precedence = "Legacy CORRECTION records override any conflicting memory record."
}
