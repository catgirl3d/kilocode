import { describe, expect, it } from "bun:test"
import { createKiloClient } from "@kilocode/sdk/v2/client"

const { KiloProvider } = await import("../../src/KiloProvider")

type Prompt = Record<string, unknown>

type Receive = (message: Record<string, unknown>) => Promise<void>

type Internals = {
  sendWebviewMessage(message: Record<string, unknown>): Promise<void>
  setupWebviewMessageHandler(webview: { onDidReceiveMessage: (handler: Receive) => { dispose(): void } }): void
  resolveSession: () => Promise<{ sid: string; dir: string }>
  gatherEditorContext: () => Promise<Record<string, never>>
}

// The real SDK client and the real provider; only the network (fetch) is answered by the caller.
function wire(fetch: typeof globalThis.fetch) {
  const client = createKiloClient({ baseUrl: "http://kilo.test", fetch })
  const connection = {
    getClient: () => client,
    resolveEventSessionId: () => undefined,
    recordMessageSessionId: () => undefined,
    prepareTools: async () => {},
    onSessionAcknowledged: () => () => undefined,
  }
  const provider = new KiloProvider({} as never, connection as never, undefined, {
    rootDirectory: () => "C:/workspace",
  })
  const internal = provider as unknown as Internals
  internal.gatherEditorContext = async () => ({})
  return internal
}

function setup() {
  const sent: Prompt[] = []
  const fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      sent.push((await request.clone().json()) as Prompt)
      return new Response(null, { status: 204 })
    },
    { preconnect: globalThis.fetch.preconnect },
  ) satisfies typeof globalThis.fetch
  return { internal: wire(fetch), sent }
}

const base = { type: "sendMessage", text: "hello", messageID: "msg_a", sessionID: "ses_a" }

describe("KiloProvider subagent sends", () => {
  it("forwards a model to prompt_async through the real SDK", async () => {
    const { internal, sent } = setup()
    await internal.sendWebviewMessage({ ...base, subagent: { providerID: "kilo", modelID: "next" } })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.subagent).toEqual({ providerID: "kilo", modelID: "next" })
  })

  it("forwards null so the session returns to the Settings default", async () => {
    const { internal, sent } = setup()
    await internal.sendWebviewMessage({ ...base, subagent: null })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toHaveProperty("subagent", null)
  })

  it("omits the field when the webview did not send one", async () => {
    const { internal, sent } = setup()
    await internal.sendWebviewMessage(base)
    expect(sent).toHaveLength(1)
    expect("subagent" in sent[0]!).toBe(false)
  })

  it("drops a malformed field instead of sending it", async () => {
    const { internal, sent } = setup()
    for (const subagent of ["kilo/next", { providerID: "kilo" }, { providerID: "", modelID: "next" }, 3]) {
      await internal.sendWebviewMessage({ ...base, subagent })
    }
    expect(sent).toHaveLength(4)
    for (const body of sent) expect("subagent" in body).toBe(false)
  })

  it("keeps the model, the agent and the subagent choice together", async () => {
    const { internal, sent } = setup()
    await internal.sendWebviewMessage({
      ...base,
      providerID: "openai",
      modelID: "gpt",
      agent: "code",
      subagent: { providerID: "kilo", modelID: "next" },
    })
    expect(sent[0]?.model).toEqual({ providerID: "openai", modelID: "gpt" })
    expect(sent[0]?.agent).toBe("code")
    expect(sent[0]?.subagent).toEqual({ providerID: "kilo", modelID: "next" })
  })
})

describe("KiloProvider subagent commands", () => {
  // Drive the real sendCommand case through the webview message handler.
  async function dispatch(message: Record<string, unknown>) {
    const { internal, sent } = setup()
    internal.resolveSession = async () => ({ sid: "ses_a", dir: "C:/workspace" })
    const listener = Promise.withResolvers<Receive>()
    internal.setupWebviewMessageHandler({
      onDidReceiveMessage: (handler) => {
        listener.resolve(handler)
        return { dispose: () => {} }
      },
    })
    const receive = await listener.promise
    await receive(message)
    return sent
  }

  const command = { type: "sendCommand", command: "init", arguments: "", messageID: "msg_a", sessionID: "ses_a" }

  it("forwards a model to /command", async () => {
    const sent = await dispatch({ ...command, subagent: { providerID: "kilo", modelID: "next" } })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ command: "init" })
    expect(sent[0]?.subagent).toEqual({ providerID: "kilo", modelID: "next" })
  })

  it("forwards null so the command returns the session to the Settings default", async () => {
    const sent = await dispatch({ ...command, subagent: null })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toHaveProperty("subagent", null)
  })

  it("omits the field when the webview did not send one", async () => {
    const sent = await dispatch(command)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ command: "init" })
    expect("subagent" in sent[0]!).toBe(false)
  })
})

describe("KiloProvider subagent cloud import", () => {
  const promptPath = "/session/ses_local/prompt_async"
  const commandPath = "/session/ses_local/command"

  // The import answers with the new local session. Every other request is recorded by path and body.
  function cloud() {
    const requests: Array<{ path: string; body: Prompt }> = []
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init)
        const path = new URL(request.url).pathname
        if (path.endsWith("/kilo/cloud/session/import")) {
          return Response.json({
            id: "ses_local",
            title: "Imported",
            directory: "C:/workspace",
            time: { created: 1, updated: 1 },
          })
        }
        requests.push({ path, body: (await request.clone().json()) as Prompt })
        if (path.endsWith("/command")) return Response.json({ info: { id: "msg_reply", role: "assistant" }, parts: [] })
        return new Response(null, { status: 204 })
      },
      { preconnect: globalThis.fetch.preconnect },
    ) satisfies typeof globalThis.fetch
    return { internal: wire(fetch), requests }
  }

  // Drive the real importAndSend case through the webview message handler. The case does not
  // await the import, so wait (bounded) for the request it makes on the new local session.
  async function importAndSend(message: Record<string, unknown>, path: string) {
    const { internal, requests } = cloud()
    const listener = Promise.withResolvers<Receive>()
    internal.setupWebviewMessageHandler({
      onDidReceiveMessage: (handler) => {
        listener.resolve(handler)
        return { dispose: () => {} }
      },
    })
    const receive = await listener.promise
    await receive(message)
    const found = () => requests.find((request) => request.path === path)
    const deadline = Date.now() + 2_000
    while (!found()) {
      if (Date.now() > deadline) {
        const seen = requests.map((request) => request.path).join(", ") || "none"
        throw new Error(`no request to ${path}; saw ${seen}`)
      }
      await Bun.sleep(10)
    }
    return found()!.body
  }

  it("forwards the webview's model to the new session's prompt", async () => {
    const body = await importAndSend(
      {
        type: "importAndSend",
        cloudSessionId: "cloud-1",
        text: "hello",
        messageID: "msg_a",
        subagent: { providerID: "kilo", modelID: "next" },
      },
      promptPath,
    )
    expect(body.subagent).toEqual({ providerID: "kilo", modelID: "next" })
  })

  it("forwards null to the new session's command so it returns to the Settings default", async () => {
    const body = await importAndSend(
      { type: "importAndSend", cloudSessionId: "cloud-1", command: "init", commandArgs: "", subagent: null },
      commandPath,
    )
    expect(body).toHaveProperty("subagent", null)
  })

  it("omits the field when the webview did not send one", async () => {
    const body = await importAndSend(
      { type: "importAndSend", cloudSessionId: "cloud-1", text: "hello", messageID: "msg_a" },
      promptPath,
    )
    expect("subagent" in body).toBe(false)
  })
})
