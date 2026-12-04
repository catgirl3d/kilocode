// fork_change - new file
// Runtime-free: renders the user's answers to the agent's earlier `question` calls for the advisor brief.

export const DECISIONS_LIMIT = 8_000
const ENTRY_LIMIT = 2_000

export type Decision = { question: string; answer: string }

/** Oldest first in, oldest first out; keeps the newest whole entries that fit the limit. */
export function render(items: Decision[]) {
  const kept: string[] = []
  let size = 0
  for (const item of items.toReversed()) {
    const line = `- "${item.question.trim()}" → ${item.answer.trim() || "Unanswered"}`
    const text = line.length > ENTRY_LIMIT ? `${line.slice(0, ENTRY_LIMIT)} (truncated)` : line
    if (size + text.length + 1 > DECISIONS_LIMIT) break
    kept.unshift(text)
    size += text.length + 1
  }
  if (kept.length === 0) return undefined
  return kept.join("\n")
}
