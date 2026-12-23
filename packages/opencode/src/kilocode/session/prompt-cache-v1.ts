// fork_change - new file
import { Effect } from "effect"
import { Identifier } from "@/id/id"
import { MessageV2 } from "@/session/message-v2"
import { PartID, type MessageID, type SessionID } from "@/session/schema"
import { KiloPromptCache } from "./prompt-cache"
import { KiloSessionMessageOrder } from "./message-order"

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

  /**
   * Media of a compacted chat as plain data for `KiloPromptCache.media`. `start` is the first user message after
   * every completed summary, because array order is not chronological after a compaction. The turn rule must match
   * `stripHistoricalMedia`.
   */
  export function media(msgs: MessageV2.WithParts[]) {
    const summaries = msgs.flatMap((msg, index) =>
      msg.info.role === "assistant" && msg.info.summary === true && msg.info.finish && !msg.info.error
        ? [{ msg, index }]
        : [],
    )
    const first = msgs.findIndex(
      (msg, index) =>
        msg.info.role === "user" &&
        summaries.every((item) => KiloSessionMessageOrder.compare(msg, item.msg, index, item.index) > 0),
    )
    return KiloPromptCache.media({
      start: first === -1 ? msgs.length - 1 : first,
      items: msgs.map((msg) => ({ turn: turn(msg), size: size(msg) })),
    })
  }

  function turn(msg: MessageV2.WithParts) {
    return msg.info.role === "user" && msg.parts.some((item) => item.type !== "text" || !item.synthetic)
  }

  /**
   * Base64 length of the media that the model receives from this message. Only the attachments that
   * `toModelMessagesEffect` sends are counted, except that a completed tool keeps its attachments in the count
   * even after `time.compacted`: pruning an old output later must not move the cut back.
   */
  function size(msg: MessageV2.WithParts) {
    return msg.parts.reduce((total, item) => {
      if (item.type === "file" && msg.info.role === "user" && MessageV2.isMedia(item.mime)) {
        return total + item.url.length
      }
      if (item.type !== "tool" || item.state.status !== "completed") return total
      if (["send_file", "generate_image"].includes(item.tool)) return total
      return (item.state.attachments ?? []).reduce(
        (sum, attachment) => (MessageV2.isMedia(attachment.mime) ? sum + attachment.url.length : sum),
        total,
      )
    }, 0)
  }
}
