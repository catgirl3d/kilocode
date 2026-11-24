// fork_change - new file

const KEY = "kilo.subagent"

export type SubagentChoice = { providerID: string; modelID: string }

function parse(value: unknown): SubagentChoice | undefined {
  if (!value || typeof value !== "object") return undefined
  const providerID = "providerID" in value ? value.providerID : undefined
  const modelID = "modelID" in value ? value.modelID : undefined
  if (typeof providerID !== "string" || !providerID) return undefined
  if (typeof modelID !== "string" || !modelID) return undefined
  return { providerID, modelID }
}

/** The session's own subagent model from its metadata, or null when it follows the Settings default. */
export function subagentOf(metadata?: Record<string, unknown> | null): SubagentChoice | null {
  return parse(metadata?.[KEY]) ?? null
}

/** The prompt field from a webview message: a model sets it, null resets it, anything else leaves it untouched. */
export function subagentChoice(value: unknown): SubagentChoice | null | undefined {
  if (value === null) return null
  return parse(value)
}
