import { describe, it, expect } from "bun:test"
import { createRoot } from "solid-js"
import { createDeferredSends, type DeferredSendInput } from "../../webview-ui/src/context/session-deferred"

const input = (sessionID: string, text: string, id: string): DeferredSendInput & { id: string } => ({
  sessionID,
  id,
  text,
  draft: text,
  preview: text,
})

const create = () =>
  createRoot((dispose) => {
    const deferred = createDeferredSends()
    return { deferred, dispose }
  })

describe("createDeferredSends", () => {
  it("adds items and lists them in order", () => {
    const { deferred, dispose } = create()

    deferred.add(input("a", "first", "msg-1"))
    deferred.add(input("a", "second", "msg-2"))

    expect(deferred.list("a").map((item) => item.text)).toEqual(["first", "second"])
    dispose()
  })

  it("removes the matching item and drops the session key when empty", () => {
    const { deferred, dispose } = create()
    deferred.add(input("a", "first", "msg-1"))

    deferred.cancel("a", "msg-1")

    expect(deferred.list("a")).toEqual([])
    dispose()
  })

  it("removes only the items whose prompt has a reply", () => {
    const { deferred, dispose } = create()
    deferred.add(input("a", "first", "msg-1"))
    deferred.add(input("a", "second", "msg-2"))
    deferred.add(input("b", "other", "msg-3"))

    deferred.replied("a", ["msg-2", "msg-9"])
    deferred.replied("c", ["msg-1"])

    expect(deferred.list("a").map((item) => item.id)).toEqual(["msg-1"])
    expect(deferred.list("b").map((item) => item.id)).toEqual(["msg-3"])
    dispose()
  })

  it("clears only the requested session", () => {
    const { deferred, dispose } = create()
    deferred.add(input("a", "first", "msg-1"))
    deferred.add(input("b", "other", "msg-2"))

    deferred.clear("a")

    expect(deferred.list("a")).toEqual([])
    expect(deferred.list("b").map((item) => item.text)).toEqual(["other"])
    dispose()
  })

  it("confirms an item that appears in the server queue", () => {
    const { deferred, dispose } = create()
    deferred.add(input("a", "queued", "msg-1"))

    deferred.sync("a", ["msg-1"])

    expect(deferred.list("a")).toEqual([expect.objectContaining({ id: "msg-1", queued: true })])
    dispose()
  })

  it("keeps an unconfirmed item while its send is still in flight", () => {
    const { deferred, dispose } = create()
    deferred.add(input("a", "pending", "msg-1"))

    deferred.sync("a", [])

    expect(deferred.list("a").map((item) => item.id)).toEqual(["msg-1"])
    dispose()
  })

  it("removes a confirmed item once the queue starts or drops it", () => {
    const { deferred, dispose } = create()
    deferred.add(input("a", "queued", "msg-1"))
    deferred.sync("a", ["msg-1"])

    deferred.sync("a", [])

    expect(deferred.list("a")).toEqual([])
    dispose()
  })

  it("keeps other sessions untouched when syncing one session", () => {
    const { deferred, dispose } = create()
    deferred.add(input("a", "queued", "msg-1"))
    deferred.add(input("b", "other", "msg-2"))

    deferred.sync("a", [])

    expect(deferred.list("a").map((item) => item.id)).toEqual(["msg-1"])
    expect(deferred.list("b").map((item) => item.id)).toEqual(["msg-2"])
    dispose()
  })
})
