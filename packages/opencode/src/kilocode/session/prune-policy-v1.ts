// fork_change - new file
import type { Provider } from "@/provider/provider"
import type { MessageV2 } from "@/session/message-v2"
import { KiloPrunePolicy } from "./prune-policy"

export namespace KiloPrunePolicyV1 {
  export function minimum(input: { model: Provider.Model; msgs: MessageV2.WithParts[]; bytes: number; limit: number }) {
    return KiloPrunePolicy.minimum({
      bytes: input.bytes,
      limit: input.limit,
      strict: strict(input.model),
      current: { provider: input.model.providerID, model: input.model.id, at: Date.now() },
      previous: previous(input.msgs),
    })
  }

  /**
   * The last request that reached a model. Shell commands and subtasks leave assistant messages without tokens, and
   * array order is not chronological after a compaction. `created` is when the request went out: a long tool runs
   * inside the step, so `completed` would hide the pause.
   */
  function previous(msgs: MessageV2.WithParts[]) {
    const last = msgs.reduce<MessageV2.Assistant | undefined>((found, msg) => {
      if (msg.info.role !== "assistant" || msg.info.summary) return found
      const tokens = msg.info.tokens
      if (tokens.input + tokens.cache.read + tokens.cache.write === 0) return found
      return found && found.time.created > msg.info.time.created ? found : msg.info
    }, undefined)
    if (!last) return undefined
    return { provider: last.providerID, model: last.modelID, at: last.time.created }
  }

  /** Claude drops all later thinking when an earlier tool result changes. An auto-routed model can be Claude. */
  function strict(model: Provider.Model) {
    return (
      !!model.family?.toLowerCase().startsWith("claude") ||
      model.api.id.toLowerCase().includes("claude") ||
      model.id.startsWith("kilo-auto/")
    )
  }
}
