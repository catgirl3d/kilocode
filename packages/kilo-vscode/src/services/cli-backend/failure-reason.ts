// fork_change - new file

function label(error: Error): string {
  const code = "code" in error && typeof error.code === "string" ? error.code : undefined
  const text = error.message || (code === undefined ? error.name : "")
  if (code === undefined || text.includes(code)) return text
  return text ? `${text} (${code})` : code
}

/**
 * One line for a failed request, including its causes. Node's fetch rejects with a bare
 * "fetch failed" or "terminated" and keeps the socket error, such as ECONNRESET, in `cause`.
 */
export function failureReason(error: unknown, seen = new Set<unknown>()): string {
  if (!(error instanceof Error)) return String(error)
  seen.add(error)
  const parts = error instanceof AggregateError && !error.message ? [] : [label(error)]
  const inner = error instanceof AggregateError ? error.errors : [error.cause]
  const causes = inner.filter((item) => item != null && !seen.has(item)).map((item) => failureReason(item, seen))
  if (causes.length > 0) parts.push(causes.join(", "))
  return parts.join(": ") || error.name
}
