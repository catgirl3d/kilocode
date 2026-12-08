// fork_change - new file
// Prompt-cache layout helpers. Pure data in, pure data out, so the v2 port only re-wires the adapter.
export namespace KiloPromptCache {
  const MAX = 512
  const shells = new Map<string, string>()

  export const MEMORY_OPEN = "<kilo_memory>"

  /**
   * Last known editor shell of a session. Synthetic user messages (background task results, compaction
   * continues, plan follow-ups) carry no editor context; without a remembered shell the system `<env>` block
   * changes and the provider prompt cache is lost for the whole conversation.
   */
  export function shell(input: { session: string; shells: (string | undefined)[] }) {
    const found = input.shells.findLast((item) => !!item)
    if (!found) return shells.get(input.session)
    shells.delete(input.session)
    shells.set(input.session, found)
    if (shells.size > MAX) {
      const oldest = shells.keys().next().value
      if (oldest !== undefined) shells.delete(oldest)
    }
    return found
  }

  /** Startup memory as the leading text of the first user message; undefined when there is none. */
  export function memory(blocks: string[]) {
    if (blocks.length === 0) return undefined
    return [MEMORY_OPEN, ...blocks, "</kilo_memory>", "", ""].join("\n")
  }
}
