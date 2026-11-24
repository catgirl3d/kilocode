// fork_change - new file
import { Option, Schema } from "effect"

/**
 * The subagent model a chat chose for its own session. It lives in session
 * metadata so it survives reloads and never touches config, which would
 * dispose every loaded instance and cancel running turns.
 */
export const KEY = "kilo.subagent"

export const Choice = Schema.Struct({
  providerID: Schema.NonEmptyString,
  modelID: Schema.NonEmptyString,
})
export type Choice = Schema.Schema.Type<typeof Choice>

const decode = Schema.decodeUnknownOption(Choice)

/** Decode the stored choice. A malformed value reads as no choice. */
export function read(metadata?: Record<string, unknown> | null): Choice | undefined {
  const choice = Option.getOrUndefined(decode(metadata?.[KEY]))
  if (!choice) return undefined
  return { providerID: choice.providerID, modelID: choice.modelID }
}

/**
 * Next metadata for a new choice, or `undefined` when nothing changes. `null`
 * removes the key. Every other key is kept and the input is never mutated.
 */
export function apply(
  metadata: Record<string, unknown> | null | undefined,
  value: Pick<Choice, "providerID" | "modelID"> | null,
): Record<string, unknown> | undefined {
  const base = metadata ?? {}
  if (value === null) {
    if (!(KEY in base)) return undefined
    return Object.fromEntries(Object.entries(base).filter(([key]) => key !== KEY))
  }
  const stored = read(base)
  if (stored && stored.providerID === value.providerID && stored.modelID === value.modelID) return undefined
  return { ...base, [KEY]: { providerID: value.providerID, modelID: value.modelID } }
}

export * as KiloSubagentChoice from "./subagent-choice"
