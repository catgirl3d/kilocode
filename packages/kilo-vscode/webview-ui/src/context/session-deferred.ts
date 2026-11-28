// fork_change - new file
import { createStore, produce } from "solid-js/store"
import type { BrowserFeedbackData } from "../../../src/shared/browser-feedback"
import type { CodeContext } from "../../../src/shared/code-context"
import type { ReviewMessageData } from "../../../src/shared/review-comments"
import type { FileAttachment } from "../types/messages"

export type DeferredSendInput = {
  sessionID: string
  text: string
  draft: string
  preview: string
  files?: FileAttachment[]
  review?: ReviewMessageData
  browserFeedback?: BrowserFeedbackData
  contexts?: CodeContext[]
  context?: string
}

// `id` is the server message ID of the queued prompt; `queued` marks an item
// the server queue has confirmed. The chip mirrors the server queue.
export type DeferredSend = DeferredSendInput & { id: string; queued?: boolean }

export function createDeferredSends() {
  const [items, setItems] = createStore<Record<string, DeferredSend[]>>({})
  const list = (sessionID?: string) => (sessionID ? (items[sessionID] ?? []) : [])
  const remove = (sessionID: string, id: string) =>
    setItems(
      produce((state) => {
        const current = state[sessionID]
        if (!current) return
        const next = current.filter((item) => item.id !== id)
        if (next.length > 0) state[sessionID] = next
        else delete state[sessionID]
      }),
    )
  const clear = (sessionID: string) =>
    setItems(
      produce((state) => {
        delete state[sessionID]
      }),
    )
  const add = (input: DeferredSendInput & { id: string }) => {
    setItems(input.sessionID, (current = []) => [...current, { ...input }])
    return true
  }
  // Reconcile with the server queue. An item missing from the queue after it
  // was confirmed has started or was dropped, so it leaves the chip. An
  // unconfirmed item stays while its send is still in flight.
  const sync = (sessionID: string, queued: string[]) => {
    const ids = new Set(queued)
    setItems(
      produce((state) => {
        const current = state[sessionID]
        if (!current) return
        const next = current.flatMap((item) => {
          if (ids.has(item.id)) return [{ ...item, queued: true }]
          if (item.queued) return []
          return [item]
        })
        if (next.length > 0) state[sessionID] = next
        else delete state[sessionID]
      }),
    )
  }
  // A reply means the prompt has started, also when its queue event was missed
  // or it started at once on an idle session, so its chip leaves.
  const replied = (sessionID: string, parents: string[]) => {
    for (const item of [...list(sessionID)]) if (parents.includes(item.id)) remove(sessionID, item.id)
  }
  return { list, add, cancel: remove, clear, sync, replied }
}
