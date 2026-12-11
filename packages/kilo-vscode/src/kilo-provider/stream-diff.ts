// fork_change - new file
import { diffLines } from "diff"

// Two long unrelated texts make a diff quadratic, and this runs on the extension host on every flush.
const LIMIT = 400

// Added and removed lines of a streamed edit, without the unchanged lines the model repeats as context.
// Undefined when there is nothing to compare, or the texts differ by more than LIMIT lines.
export function compare(before: unknown, after: unknown) {
  if (typeof before !== "string" || typeof after !== "string" || !before || !after) return undefined
  const diff = diffLines(terminate(before), terminate(after), { stripTrailingCr: true, maxEditLength: LIMIT })
  if (!diff) return undefined
  return {
    additions: diff.reduce((sum, change) => sum + (change.added ? change.count : 0), 0),
    deletions: diff.reduce((sum, change) => sum + (change.removed ? change.count : 0), 0),
  }
}

// diffLines treats a last line without a newline as different from the same line with one.
function terminate(text: string) {
  return text.endsWith("\n") ? text : text + "\n"
}
