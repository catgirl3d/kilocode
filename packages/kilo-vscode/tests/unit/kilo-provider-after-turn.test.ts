import { describe, expect, it } from "bun:test"
import { createKiloClient } from "@kilocode/sdk/v2/client"

const { KiloProvider } = await import("../../src/KiloProvider")

type Prompt = Record<string, unknown>

type Internals = {
  sendWebviewMessage(message: Record<string, unknown>): Promise<void>
  gatherEditorContext: () => Promise<Record<string, never>>
}

type Sent = { request: Request; body: Prompt }

function setup() {
  const sent: Sent[] = []
  const fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      sent.push({ request, body: (await request.clone().json()) as Prompt })
      return new Response(null, { status: 204 })
    },
    { preconnect: globalThis.fetch.preconnect },
  ) satisfies typeof globalThis.fetch
  const client = createKiloClient({ baseUrl: "http://kilo.test", fetch })
  const connection = {
    getClient: () => client,
    resolveEventSessionId: () => undefined,
    recordMessageSessionId: () => undefined,
    prepareTools: async () => {},
  }
  const provider = new KiloProvider({} as never, connection as never, undefined, {
    rootDirectory: () => "C:/workspace",
  })
  const internal = provider as unknown as Internals
  internal.gatherEditorContext = async () => ({})
  return { internal, sent }
}

function directory(request: Request) {
  const url = new URL(request.url)
  return url.searchParams.get("directory") ?? decodeURIComponent(request.headers.get("x-kilo-directory") ?? "")
}

describe("KiloProvider afterTurn sends", () => {
  it("forwards afterTurn and the captured message ID through the real SDK", async () => {
    const { internal, sent } = setup()

    await internal.sendWebviewMessage({
      type: "sendMessage",
      text: "later",
      messageID: "msg_after_turn",
      sessionID: "ses_after_turn",
      afterTurn: true,
    })

    expect(sent).toHaveLength(1)
    const { request, body } = sent[0]!
    expect(request.method).toBe("POST")
    expect(new URL(request.url).pathname).toBe("/session/ses_after_turn/prompt_async")
    expect(directory(request)).toBe("C:/workspace")
    expect(body.messageID).toBe("msg_after_turn")
    expect(body.afterTurn).toBe(true)
    expect(body.parts).toContainEqual(expect.objectContaining({ type: "text", text: "later" }))
  })

  it("does not mark an ordinary send as afterTurn", async () => {
    const { internal, sent } = setup()

    await internal.sendWebviewMessage({
      type: "sendMessage",
      text: "now",
      messageID: "msg_now",
      sessionID: "ses_after_turn",
    })

    expect(sent).toHaveLength(1)
    expect(sent[0]?.body.afterTurn === false || sent[0]?.body.afterTurn === undefined).toBe(true)
  })
})
