import { describe, it, expect } from "bun:test"
import { createInflight } from "../../src/kilo-provider/inflight"

const { KiloProvider } = await import("../../src/KiloProvider")

type Internals = {
  sendWebviewMessage(message: unknown): Promise<void>
  sending: {
    track(id: unknown, run: Promise<void>): Promise<void>
    wait(id: string, limit?: number): Promise<void> | undefined
  }
  handleDeleteMessage(sessionID: string, messageID: string, requestID?: string): Promise<void>
}

function setup() {
  const calls: string[] = []
  const send = Promise.withResolvers<void>()
  const client = {
    session: {
      deleteMessage: async (input: { messageID: string }) => {
        calls.push(`delete:${input.messageID}`)
        return { data: true }
      },
    },
  }
  const provider = new KiloProvider(
    {} as never,
    { getClient: () => client, resolveEventSessionId: () => undefined } as never,
  )
  Object.assign(provider, {
    getWorkspaceDirectory: () => "C:/workspace",
    postMessage: () => {},
    isAmbiguousSession: () => false,
    handleSendMessage: async (_text: string, id?: string) => {
      calls.push(`send:${id}`)
      await send.promise
      calls.push(`sent:${id}`)
    },
  })
  return { internal: provider as unknown as Internals, calls, send }
}

const message = (id: string) => ({
  type: "sendMessage",
  text: "later",
  messageID: id,
  sessionID: "ses-1",
  afterTurn: true,
})

describe("deleteMessage during an in-flight send", () => {
  it("waits for the send of the same message before deleting it", async () => {
    const { internal, calls, send } = setup()
    const sending = internal.sending.track("msg-1", internal.sendWebviewMessage(message("msg-1")))
    const deleting = internal.handleDeleteMessage("ses-1", "msg-1", "req-1")
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(calls).toEqual(["send:msg-1"])

    send.resolve()
    await Promise.all([sending, deleting])
    expect(calls).toEqual(["send:msg-1", "sent:msg-1", "delete:msg-1"])
  })

  it("does not wait for the send of another message", async () => {
    const { internal, calls, send } = setup()
    const sending = internal.sending.track("msg-1", internal.sendWebviewMessage(message("msg-1")))
    await internal.handleDeleteMessage("ses-1", "msg-2", "req-2")
    expect(calls).toEqual(["send:msg-1", "delete:msg-2"])

    send.resolve()
    await sending
  })

  it("forgets a send once it settles", async () => {
    const { internal, send } = setup()
    const sending = internal.sending.track("msg-1", internal.sendWebviewMessage(message("msg-1")))
    expect(internal.sending.wait("msg-1")).toBeDefined()

    send.resolve()
    await sending
    expect(internal.sending.wait("msg-1")).toBeUndefined()
  })

  it("stops waiting for a stalled send after the limit", async () => {
    const inflight = createInflight()
    const stalled = Promise.withResolvers<void>()
    void inflight.track("msg-1", stalled.promise)

    await inflight.wait("msg-1", 10)

    expect(inflight.wait("msg-2", 10)).toBeUndefined()
    stalled.resolve()
  })
})
