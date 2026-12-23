// fork_change - new file
// Decides which mode's system prompt and tool list open a request. Pure data in, pure data out, so the v2 port
// only re-wires the adapter.
export namespace KiloModePrefix {
  export interface Mode {
    name: string
    native?: boolean
    prompt?: string
  }

  /** Built-in modes that can open a request the same way. */
  export const MODES = ["code", "plan", "ask", "debug"]

  /**
   * Whether the request opens like one from Code. The tool list and the system prompt come before the chat, so a
   * mode with its own would lose the provider prompt cache on every switch. A mode with its own prompt keeps it
   * while the chat has only used such modes: there is nothing to share yet.
   */
  export function shared(input: { current: Mode; modes: Mode[]; used: string[] }) {
    const code = input.modes.find((mode) => mode.name === "code")
    if (!code || !input.current.native || !MODES.includes(input.current.name)) return false
    return input.modes.some(
      (mode) => mode.prompt === code.prompt && (mode.name === input.current.name || input.used.includes(mode.name)),
    )
  }

  /** The mode's own prompt as a message reminder, for a request that opens with another prompt. */
  export function reminder(prompt: string) {
    return `\n\n<system-reminder>\n${prompt.trim()}\n</system-reminder>`
  }
}
