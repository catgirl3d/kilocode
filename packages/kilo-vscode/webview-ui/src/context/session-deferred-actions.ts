// fork_change - new file
import { Identifier } from "../utils/id"
import type { DeferredSend, DeferredSendInput } from "./session-deferred"

type Selection = { providerID: string; modelID: string }

// With `queue` the prompt waits in the CLI queue after the active turn under the
// chip ID; without it the prompt is sent as a normal prompt right away.
type Queue = { id: string; providerID?: string; modelID?: string }

type Deps = {
  connected: () => boolean
  add: (item: DeferredSend) => void
  list: (sessionID: string) => DeferredSend[]
  cancel: (sessionID: string, id: string) => void
  remove: (sessionID: string, id: string) => Promise<boolean>
  select: (sessionID: string) => Selection | null
  available: (selection: Selection | null, sessionID: string) => boolean
  send: (input: DeferredSendInput, queue?: Queue) => boolean
  restore: (sessionID: string, items: DeferredSend[]) => void
}

// A chip leaves only after the CLI removed its prompt. When removal fails the
// prompt has started or its send failed, and the reply or the failure clears it.
export function createDeferredActions(deps: Deps) {
  const find = (sessionID: string, id: string) => deps.list(sessionID).find((entry) => entry.id === id)

  function defer(input: DeferredSendInput): boolean {
    const id = Identifier.ascending("message")
    const selection = deps.select(input.sessionID)
    deps.add({ ...input, id })
    const sent = deps.send(input, { id, providerID: selection?.providerID, modelID: selection?.modelID })
    if (!sent) deps.cancel(input.sessionID, id)
    return sent
  }

  async function cancel(sessionID: string, id: string): Promise<boolean> {
    const item = find(sessionID, id)
    if (!item || !deps.connected()) return false
    if (!(await deps.remove(sessionID, id))) return false
    deps.cancel(sessionID, id)
    deps.restore(sessionID, [item])
    return true
  }

  async function release(sessionID: string, id: string): Promise<boolean> {
    const item = find(sessionID, id)
    if (!item || !deps.connected()) return false
    if (!deps.available(deps.select(sessionID), sessionID)) return false
    if (!(await deps.remove(sessionID, id))) return false
    deps.cancel(sessionID, id)
    if (deps.send(item)) return true
    // The queued copy is already gone, so a prompt that could not be sent returns to the composer.
    deps.restore(sessionID, [item])
    return false
  }

  // Offline, the CLI keeps its copies and the abort cannot reach it either, so
  // the chips stay instead of returning a duplicate to the composer.
  async function stop(scope: string): Promise<void> {
    if (!deps.connected()) return
    const held = [...deps.list(scope)]
    const removed = await Promise.all(held.map((item) => deps.remove(scope, item.id)))
    const restorable = held.filter((_, index) => removed[index])
    for (const item of restorable) deps.cancel(scope, item.id)
    if (restorable.length > 0) deps.restore(scope, restorable)
  }

  function failed(sessionID: string, messageID: string) {
    const item = find(sessionID, messageID)
    if (!item) return
    deps.cancel(sessionID, item.id)
    deps.restore(sessionID, [item])
  }

  return { defer, cancel, release, stop, failed }
}
