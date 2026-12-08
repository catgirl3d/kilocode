// fork_change - new file
import { Identifier } from "@/id/id"
import { MessageV2 } from "@/session/message-v2"
import { PartID, type SessionID } from "@/session/schema"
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
    first.parts.unshift({
      id: PartID.make(Identifier.ascending("part")),
      sessionID: first.info.sessionID,
      messageID: first.info.id,
      type: "text",
      text,
      synthetic: true,
    } satisfies MessageV2.TextPart)
  }
}
