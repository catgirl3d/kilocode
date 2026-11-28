import { describe, it, expect } from "bun:test"
import { createDeferredActions } from "../../webview-ui/src/context/session-deferred-actions"
import type { DeferredSend, DeferredSendInput } from "../../webview-ui/src/context/session-deferred"

const input = (sessionID: string, text: string): DeferredSendInput => ({
  sessionID,
  text,
  draft: text,
  preview: text,
})

const setup = () => {
  const items: DeferredSend[] = []
  const removed: string[] = []
  const reject = new Set<string>()
  const held: Array<(value: boolean) => void> = []
  const sent: Array<{ id: string; afterTurn: boolean; providerID?: string; modelID?: string }> = []
  const restored: Array<{ sessionID: string; ids: string[] }> = []
  let connected = true
  let acceptSend = true
  let available = true
  const availableScopes: string[] = []
  let hold = false
  const actions = createDeferredActions({
    connected: () => connected,
    add: (item) => items.push(item),
    list: (sessionID) => items.filter((item) => item.sessionID === sessionID),
    cancel: (sessionID, id) => {
      const index = items.findIndex((item) => item.sessionID === sessionID && item.id === id)
      if (index >= 0) items.splice(index, 1)
    },
    remove: (_sessionID, id) => {
      if (hold) {
        const wait = Promise.withResolvers<boolean>()
        held.push(wait.resolve)
        return wait.promise
      }
      if (reject.has(id)) return Promise.resolve(false)
      removed.push(id)
      return Promise.resolve(true)
    },
    select: () => ({ providerID: "provider", modelID: "model" }),
    available: (_selection, sessionID) => {
      availableScopes.push(sessionID)
      return available
    },
    send: (item, queue) => {
      if (!acceptSend) return false
      sent.push(
        queue
          ? { id: queue.id, afterTurn: true, providerID: queue.providerID, modelID: queue.modelID }
          : { id: (item as DeferredSend).id, afterTurn: false },
      )
      return true
    },
    restore: (sessionID, restoredItems) => {
      restored.push({ sessionID, ids: restoredItems.map((item) => item.id) })
    },
  })
  return {
    actions,
    items,
    removed,
    reject,
    held,
    sent,
    restored,
    availableScopes,
    setConnected: (value: boolean) => {
      connected = value
    },
    setAcceptSend: (value: boolean) => {
      acceptSend = value
    },
    setAvailable: (value: boolean) => {
      available = value
    },
    setHold: (value: boolean) => {
      hold = value
    },
  }
}

describe("createDeferredActions", () => {
  it("sends a deferred prompt immediately with afterTurn and its message ID", () => {
    const { actions, items, sent } = setup()

    expect(actions.defer(input("a", "later"))).toBe(true)

    expect(items).toHaveLength(1)
    expect(sent).toEqual([
      expect.objectContaining({
        id: items[0]!.id,
        afterTurn: true,
        providerID: "provider",
        modelID: "model",
      }),
    ])
  })

  it("drops the chip when the deferred send is not accepted", () => {
    const { actions, items, setAcceptSend } = setup()
    setAcceptSend(false)

    expect(actions.defer(input("a", "later"))).toBe(false)

    expect(items).toEqual([])
  })

  it("cancel removes the chip only after the server removed it and restores it once", async () => {
    const { actions, items, removed, restored } = setup()
    actions.defer(input("a", "later"))
    const id = items[0]!.id

    expect(await actions.cancel("a", id)).toBe(true)

    expect(removed).toEqual([id])
    expect(items).toEqual([])
    expect(restored).toEqual([{ sessionID: "a", ids: [id] }])
  })

  it("cancel keeps the chip and restores nothing when removal fails", async () => {
    const { actions, items, reject, restored } = setup()
    actions.defer(input("a", "later"))
    const id = items[0]!.id
    reject.add(id)

    expect(await actions.cancel("a", id)).toBe(false)

    expect(items.map((item) => item.id)).toEqual([id])
    expect(restored).toEqual([])
  })

  it("cancel does not call the server and restores nothing while disconnected", async () => {
    const { actions, items, removed, restored, setConnected } = setup()
    actions.defer(input("a", "later"))
    const id = items[0]!.id
    setConnected(false)

    expect(await actions.cancel("a", id)).toBe(false)

    expect(removed).toEqual([])
    expect(items.map((item) => item.id)).toEqual([id])
    expect(restored).toEqual([])
  })

  it("send now removes the queued prompt, then sends a normal prompt", async () => {
    const { actions, items, removed, sent, restored } = setup()
    actions.defer(input("a", "later"))
    const id = items[0]!.id
    sent.length = 0

    expect(await actions.release("a", id)).toBe(true)

    expect(removed).toEqual([id])
    expect(items).toEqual([])
    expect(sent).toEqual([{ id, afterTurn: false }])
    expect(restored).toEqual([])
  })

  it("release passes the target session to availability", async () => {
    const { actions, items, availableScopes } = setup()
    actions.defer(input("a", "later"))
    const id = items[0]!.id

    expect(await actions.release("a", id)).toBe(true)
    expect(availableScopes).toEqual(["a"])
  })

  it("release keeps the chip when scoped availability rejects the model", async () => {
    const { actions, items, availableScopes, setAvailable } = setup()
    actions.defer(input("a", "later"))
    const id = items[0]!.id
    setAvailable(false)

    expect(await actions.release("a", id)).toBe(false)
    expect(availableScopes).toEqual(["a"])
    expect(items.map((item) => item.id)).toEqual([id])
  })

  it("send now keeps the chip when the model is unavailable", async () => {
    const { actions, items, removed, sent, setAvailable } = setup()
    actions.defer(input("a", "later"))
    const id = items[0]!.id
    setAvailable(false)

    expect(await actions.release("a", id)).toBe(false)

    expect(removed).toEqual([])
    expect(items.map((item) => item.id)).toEqual([id])
    expect(sent).toHaveLength(1)
  })

  it("send now does not send twice when the queued prompt could not be removed", async () => {
    const { actions, items, removed, sent, reject } = setup()
    actions.defer(input("a", "later"))
    const id = items[0]!.id
    reject.add(id)

    expect(await actions.release("a", id)).toBe(false)

    expect(removed).toEqual([])
    expect(items.map((item) => item.id)).toEqual([id])
    expect(sent).toHaveLength(1)
  })

  it("send now restores the prompt when the normal send is refused after removal", async () => {
    const { actions, items, restored, setAcceptSend } = setup()
    actions.defer(input("a", "later"))
    const id = items[0]!.id
    setAcceptSend(false)

    expect(await actions.release("a", id)).toBe(false)

    expect(items).toEqual([])
    expect(restored).toEqual([{ sessionID: "a", ids: [id] }])
  })

  it("stop restores only removed prompts and keeps the chip of a prompt the server could not remove", async () => {
    const { actions, items, reject, restored } = setup()
    actions.defer(input("a", "first"))
    actions.defer(input("a", "second"))
    const [first, second] = items.map((item) => item.id)
    reject.add(second!)

    await actions.stop("a")

    expect(items.map((item) => item.id)).toEqual([second!])
    expect(restored).toEqual([{ sessionID: "a", ids: [first!] }])
  })

  it("stop asks the server to remove all prompts in parallel", async () => {
    const { actions, items, held, setHold, restored } = setup()
    actions.defer(input("a", "first"))
    actions.defer(input("a", "second"))
    setHold(true)

    const stopping = actions.stop("a")

    expect(held).toHaveLength(2)
    held.forEach((resolve) => resolve(true))
    await stopping
    expect(items).toEqual([])
    expect(restored).toHaveLength(1)
    expect(restored[0]!.ids).toHaveLength(2)
  })

  it("stop leaves the chips while offline", async () => {
    const { actions, items, removed, restored, setConnected } = setup()
    actions.defer(input("a", "first"))
    actions.defer(input("a", "second"))
    setConnected(false)

    await actions.stop("a")

    expect(removed).toEqual([])
    expect(restored).toEqual([])
    expect(items).toHaveLength(2)
  })

  it("failed removes and restores the matching prompt once", () => {
    const { actions, items, restored } = setup()
    actions.defer(input("a", "later"))
    const id = items[0]!.id

    actions.failed("a", id)
    actions.failed("a", id)

    expect(items).toEqual([])
    expect(restored).toEqual([{ sessionID: "a", ids: [id] }])
  })
})
