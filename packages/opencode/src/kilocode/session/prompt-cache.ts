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
    put(shells, input.session, found)
    return found
  }

  /** Startup memory as the leading text of the first user message; undefined when there is none. */
  export function memory(blocks: string[]) {
    if (blocks.length === 0) return undefined
    return [MEMORY_OPEN, ...blocks, "</kilo_memory>", "", ""].join("\n")
  }

  interface Note {
    message: string
    rules: string[]
    text: string
  }

  interface Rules {
    start: string | undefined
    checked: string
    pinned: string[]
    notes: Note[]
  }

  const pins = new Map<string, Rules>()

  /** Pinned rules, or undefined when the files must be read again: a new user message or a new start. */
  export function rules(input: { session: string; start: string | undefined; message: string }) {
    const pin = pins.get(input.session)
    if (!pin || pin.checked !== input.message || pin.start !== input.start) return undefined
    return pin.pinned
  }

  /**
   * Compares the current rules with the ones the model knows and returns the text for the system prompt.
   * `messages` are the visible message ids in order; `message` is the user message being answered.
   */
  export function check(input: { session: string; messages: string[]; message: string; current: string[] }) {
    const start = input.messages.at(0)
    const pin = pins.get(input.session)
    if (!pin || pin.start !== start || !same(heads(pin.pinned), heads(input.current))) {
      put(pins, input.session, { start, checked: input.message, pinned: input.current, notes: [] })
      return input.current
    }
    const notes = pin.notes.filter((note) => input.messages.includes(note.message))
    const known = notes.at(-1)?.rules ?? pin.pinned
    if (!same(known, input.current)) notes.push(notice(input.message, input.current, pin.pinned))
    put(pins, input.session, { ...pin, checked: input.message, notes })
    return pin.pinned
  }

  export function notes(session: string): readonly Note[] {
    return pins.get(session)?.notes ?? []
  }

  /**
   * Images and PDFs that a compacted chat may keep from earlier turns, in base64 characters. Dropping them breaks the
   * prompt cache, so the limit is high. It leaves room below the 4 MB request limit of the Kilo gateway for the text
   * and for the images of the current turn, which are not limited here.
   */
  const MEDIA = 2_000_000

  /**
   * Index of the message from which a compacted chat keeps its images and PDFs. `start` is the message that
   * opened the first request after the compaction: older media is dropped there, because the cache is lost anyway.
   * Newer media stays, because replacing it changes the middle of the next request. Once more than MEDIA has piled
   * up, the next turn drops all of it together. A decision depends only on earlier messages, so it never changes.
   */
  export function media(input: { start: number; items: { turn: boolean; size: number }[] }) {
    let cut = 0
    let size = 0
    for (const [index, item] of input.items.entries()) {
      if (item.turn && (index <= input.start || size > MEDIA)) {
        cut = index
        size = 0
      }
      size += item.size
    }
    return cut
  }

  function put<T>(map: Map<string, T>, key: string, value: T) {
    map.delete(key)
    map.set(key, value)
    if (map.size <= MAX) return
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }

  function same(a: string[], b: string[]) {
    return a.length === b.length && a.every((item, index) => item === b.at(index))
  }

  function head(item: string) {
    return item.split("\n").at(0) ?? ""
  }

  function heads(items: string[]) {
    return items.map(head)
  }

  function notice(message: string, current: string[], pinned: string[]): Note {
    const paths = current
      .filter((item, index) => item !== pinned.at(index))
      .map((item) => `- ${head(item).replace("Instructions from: ", "")}`)
    const body =
      paths.length === 0
        ? [
            "The instruction files match the system prompt again. This replaces any earlier notice: follow the system prompt.",
          ]
        : [
            "These instruction files now differ from the versions in the system prompt. This replaces any earlier notice.",
            ...paths,
            "If you changed them yourself, follow your new version. Otherwise read the files before you continue and follow the new text. While a rebase or merge is unfinished, the files may lack some rules: keep every system prompt rule that they do not replace.",
          ]
    return {
      message,
      rules: current,
      text: ["", "", "<instructions_update>", ...body, "</instructions_update>"].join("\n"),
    }
  }
}
