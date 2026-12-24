// fork_change - new file
// Decides how many tokens a run must free before old tool outputs are cleared. Pure data in, pure data out, so the
// v2 port only re-wires the adapter.
export namespace KiloPrunePolicy {
  /** While the prompt cache is alive. A clear loses the cache from the first cleared output on, so it must be worth it. */
  const WARM = 75_000

  /** When the cache is lost anyway, or the request has to become smaller. */
  const COLD = 20_000

  /** A pause after which the cache counts as lost. */
  const IDLE = 60 * 60 * 1000

  /**
   * Request size that has to shrink. It leaves room below the 4 MB request limit of the Kilo gateway for the system
   * prompt and the tools, which are not part of `bytes`.
   */
  const LARGE = 2_000_000

  export interface Request {
    provider: string
    model: string
    at: number
  }

  /**
   * The tokens that a run must free, or undefined when it must not run. `strict` marks a model that loses its later
   * thinking when an earlier tool output changes: it is cleared only above `limit` bytes.
   */
  export function minimum(input: {
    bytes: number
    limit: number
    strict: boolean
    current: Request
    previous?: Request
  }) {
    if (input.strict) return input.bytes > input.limit ? COLD : undefined
    if (input.bytes > LARGE) return COLD
    const previous = input.previous
    if (!previous) return WARM
    if (previous.provider !== input.current.provider || previous.model !== input.current.model) return COLD
    return input.current.at - previous.at >= IDLE ? COLD : WARM
  }
}
