// fork_change - new file
import type { ModelSelection, SessionInfo } from "../types/messages"

/**
 * Per-scope subagent model pick. A model is the chat's own choice, null resets
 * the chat to the Settings default, and a scope with no entry is untouched, so
 * its prompts leave the stored choice alone.
 */
export type SubagentPick = ModelSelection | null

/**
 * Scopes are the ones the main model pick uses: the no-session composer, a
 * draft or pending tab, or a real session. The caller supplies the scope
 * resolver so both stay identical.
 */
export function createSessionSubagent(opts: {
  picks: () => Record<string, SubagentPick | undefined>
  scope: (id?: string) => string
  /** Undefined forgets the scope. */
  set: (scope: string, value: SubagentPick | undefined) => void
}) {
  /** A plain copy: the store hands out proxies, and postMessage cannot clone a proxy. */
  function get(id?: string): SubagentPick | undefined {
    const value = opts.picks()[opts.scope(id)]
    if (!value) return value
    return { providerID: value.providerID, modelID: value.modelID }
  }

  function put(id: string | undefined, value: SubagentPick) {
    opts.set(opts.scope(id), value ? { providerID: value.providerID, modelID: value.modelID } : null)
  }

  /** Carry a pick from one scope into another and leave nothing behind, as a draft or the composer hands over. */
  function move(from: string, to: string) {
    const value = opts.picks()[from]
    if (value !== undefined) opts.set(to, value)
    opts.set(from, undefined)
  }

  /** Adopt the session's stored choice unless this scope already chose, so local choices win. */
  function recover(info: Pick<SessionInfo, "id" | "subagent">) {
    if (opts.picks()[info.id] !== undefined) return
    if (!info.subagent) return
    opts.set(info.id, { providerID: info.subagent.providerID, modelID: info.subagent.modelID })
  }

  return { get, put, move, recover }
}
