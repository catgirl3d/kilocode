// fork_change - new file
import { Effect } from "effect"
import { Identifier } from "@/id/id"
import { MessageV2 } from "@/session/message-v2"
import { PartID, type MessageID, type SessionID } from "@/session/schema"
import { KiloPromptCache } from "./prompt-cache"

export namespace KiloPromptCacheV1 {
  /** Editor context for the system `<env>` block, with the session's last known shell. */
  export function envContext(input: {
    sessionID: SessionID
    msgs: MessageV2.WithParts[]
    editor?: MessageV2.User["editorContext"]
  }) {
    const shell = KiloPromptCache.shell({
      session: input.sessionID,
      shells: input.msgs.map((msg) => (msg.info.role === "user" ? msg.info.editorContext?.shell : undefined)),
    })
    if (!shell) return input.editor
    return { ...input.editor, shell }
  }

  /**
   * Prepends the pinned startup memory to the first user message of this request, in memory only (never
   * persisted). Memory changes after every session; in the system prompt it preceded the instructions,
   * skills and tool schemas, so every new session lost the provider prompt cache for all of them.
   */
  export function injectMemory(input: { msgs: MessageV2.WithParts[]; blocks: string[] }) {
    const text = KiloPromptCache.memory(input.blocks)
    if (!text) return
    const first = input.msgs.find((msg) => msg.info.role === "user")
    if (!first) return
    const head = first.parts.at(0)
    if (head?.type === "text" && head.synthetic && head.text.startsWith(KiloPromptCache.MEMORY_OPEN)) return
    first.parts.unshift(part(first, text))
  }

  /**
   * Instruction files are pinned per session, because any change to them changes the system prompt and loses
   * the provider prompt cache. A change is announced by a synthetic note on the user message instead. Notes are
   * re-added on every request at the same place, so the prefix stays identical.
   */
  export const instructions = Effect.fn("KiloPromptCacheV1.instructions")(function* <E, R>(input: {
    sessionID: SessionID
    msgs: MessageV2.WithParts[]
    user: MessageID
    load: Effect.Effect<string[], E, R>
  }) {
    const ids = input.msgs.map((msg) => msg.info.id)
    const pinned = KiloPromptCache.rules({ session: input.sessionID, start: ids.at(0), message: input.user })
    const text =
      pinned ??
      KiloPromptCache.check({
        session: input.sessionID,
        messages: ids,
        message: input.user,
        current: yield* input.load.pipe(Effect.orDie),
      })
    for (const note of KiloPromptCache.notes(input.sessionID)) {
      const msg = input.msgs.find((item) => item.info.id === note.message)
      if (msg) msg.parts.push(part(msg, note.text))
    }
    return text
  })

  function part(msg: MessageV2.WithParts, text: string) {
    return {
      id: PartID.make(Identifier.ascending("part")),
      sessionID: msg.info.sessionID,
      messageID: msg.info.id,
      type: "text",
      text,
      synthetic: true,
    } satisfies MessageV2.TextPart
  }
}
