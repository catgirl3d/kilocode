import { describe, expect, it } from "bun:test"
import { createKiloClient } from "@kilocode/sdk/v2/client"
import {
  handleImportAndSend,
  handleRequestCloudSessionData,
  type CloudSessionContext,
} from "../../src/kilo-provider/handlers/cloud-session"

function stalled(options?: { signal?: AbortSignal }) {
  return new Promise<never>((_resolve, reject) => {
    options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true })
  })
}

function preview(sessionId: string, current = () => true) {
  return { sessionId, requestID: "preview", directory: "/repo", scope: "account:1", current }
}

function context(sent: unknown[]) {
  return {
    client: {
      kilo: {
        cloud: {
          session: {
            get: (_params: { id: string }, options?: { signal?: AbortSignal }) => stalled(options),
            import: (_params: { sessionId: string; directory: string }, options?: { signal?: AbortSignal }) =>
              stalled(options),
          },
        },
      },
    },
    currentSession: null,
    trackedSessionIds: new Set<string>(),
    connectionService: { recordMessageSessionId: () => undefined },
    postMessage: (message: unknown) => sent.push(message),
    getWorkspaceDirectory: () => "/repo",
    gatherEditorContext: async () => ({}),
  } as unknown as CloudSessionContext
}

describe("cloud session preview handler", () => {
  it.each(["", "pause", "clear", "resume"])("only shows bare goal status after cloud import: %j", async (args) => {
    const sent: unknown[] = []
    const notices: string[] = []
    const ctx: CloudSessionContext = {
      ...context(sent),
      client: {
        kilo: {
          cloud: {
            session: { import: async () => ({ data: { id: "local", time: { created: 1, updated: 1 } } }) },
          },
        },
        session: {
          command: async () => ({ data: { parts: [{ type: "text", text: "Goal paused" }] } }),
        },
      } as unknown as CloudSessionContext["client"],
      notify: (message) => notices.push(message),
    }
    await handleImportAndSend(
      ctx,
      "cloud",
      "/goal",
      "message",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "goal",
      args,
    )
    expect(notices).toEqual(args ? [] : ["Goal paused"])
    expect(sent).toContainEqual({ type: "sessionCommandCompleted", messageID: "message" })
  })

  it("reports a failure when the CLI preview request stalls", async () => {
    const timeout = AbortSignal.timeout
    AbortSignal.timeout = () => {
      const controller = new AbortController()
      queueMicrotask(() => controller.abort(new DOMException("The operation timed out", "TimeoutError")))
      return controller.signal
    }

    try {
      const sent: unknown[] = []
      const outcome = await Promise.race([
        handleRequestCloudSessionData(context(sent), preview("cloud-session")).then(() => "resolved" as const),
        Bun.sleep(50).then(() => "still-pending" as const),
      ])

      expect(outcome).toBe("resolved")
      expect(sent).toEqual([
        {
          type: "cloudSessionImportFailed",
          cloudSessionId: "cloud-session",
          requestID: "preview",
          error: "The operation timed out",
        },
      ])
    } finally {
      AbortSignal.timeout = timeout
    }
  })

  it("sorts preview messages by time.created with id tiebreak and keeps parentID", async () => {
    const sent: unknown[] = []
    const msg = (id: string, role: "user" | "assistant", created: number, parentID?: string) => ({
      info: { id, sessionID: "cloud-session", role, parentID, time: { created } },
      parts: [],
    })
    const ctx: CloudSessionContext = {
      ...context(sent),
      client: {
        kilo: {
          cloud: {
            session: {
              get: async () => ({
                data: {
                  info: { id: "cloud-session", title: "Preview", time: { created: 1, updated: 1 } },
                  // Assistant, User per turn with same-millisecond time ties —
                  // the shape the cloud export can return.
                  messages: [
                    msg("m4", "assistant", 3000, "m3"),
                    msg("m3", "user", 3000),
                    msg("m2", "assistant", 2000, "m1"),
                    msg("m1", "user", 2000),
                  ],
                },
              }),
            },
          },
        },
      } as unknown as CloudSessionContext["client"],
    }

    await handleRequestCloudSessionData(ctx, preview("cloud-session"))

    const loaded = sent.find(
      (m): m is { type: "cloudSessionDataLoaded"; messages: Array<{ id: string; parentID?: string }> } =>
        (m as { type?: string }).type === "cloudSessionDataLoaded",
    )
    expect(loaded?.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3", "m4"])
    expect(loaded?.messages.map((m) => m.parentID)).toEqual([undefined, "m1", undefined, "m3"])
    expect(loaded).toMatchObject({ requestID: "preview", scope: "account:1" })
  })

  it("drops a completed export from a stale account or route", async () => {
    const sent: unknown[] = []
    const base = context(sent)
    const result = Promise.withResolvers<unknown>()
    let current = true
    const client = {
      kilo: { cloud: { session: { get: () => result.promise } } },
    } as unknown as CloudSessionContext["client"]
    const pending = handleRequestCloudSessionData(
      { ...base, client },
      preview("cloud-session", () => current),
    )
    current = false
    result.resolve({ data: { info: { id: "cloud-session", title: "Old context" }, messages: [] } })
    await pending
    expect(sent).toEqual([])
  })

  it("reports a failure when the CLI import request stalls", async () => {
    const timeout = AbortSignal.timeout
    AbortSignal.timeout = () => {
      const controller = new AbortController()
      queueMicrotask(() => controller.abort(new DOMException("The operation timed out", "TimeoutError")))
      return controller.signal
    }

    try {
      const sent: unknown[] = []
      const outcome = await Promise.race([
        handleImportAndSend(context(sent), "cloud-session", "Continue").then(() => "resolved" as const),
        Bun.sleep(50).then(() => "still-pending" as const),
      ])

      expect(outcome).toBe("resolved")
      expect(sent).toEqual([
        {
          type: "cloudSessionImportFailed",
          cloudSessionId: "cloud-session",
          error: "The operation timed out",
        },
      ])
    } finally {
      AbortSignal.timeout = timeout
    }
  })

  // The real SDK client builds the requests; only the network is answered here,
  // so a subagent field the SDK or the handler drops never reaches the bodies.
  function wired() {
    const bodies: Array<{ path: string; body: Record<string, unknown> }> = []
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init)
        const path = new URL(request.url).pathname
        if (path.endsWith("/kilo/cloud/session/import")) {
          const session = { id: "local", title: "Imported", directory: "/repo", time: { created: 1, updated: 1 } }
          return Response.json(session)
        }
        bodies.push({ path, body: (await request.clone().json()) as Record<string, unknown> })
        if (path.endsWith("/command")) return Response.json({ info: { id: "msg_reply", role: "assistant" }, parts: [] })
        return new Response(null, { status: 204 })
      },
      { preconnect: globalThis.fetch.preconnect },
    ) satisfies typeof globalThis.fetch
    const ctx: CloudSessionContext = {
      ...context([]),
      client: createKiloClient({ baseUrl: "http://kilo.test", fetch }),
    }
    return { ctx, bodies }
  }

  const send = (
    ctx: CloudSessionContext,
    command?: string,
    subagent?: { providerID: string; modelID: string } | null,
  ) =>
    handleImportAndSend(
      ctx,
      "cloud",
      command ? `/${command}` : "Continue",
      "message",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      command,
      undefined,
      undefined,
      undefined,
      ...(subagent === undefined ? [] : [subagent]),
    )

  it("sends the subagent choice with the first message after a cloud import", async () => {
    const { ctx, bodies } = wired()
    await send(ctx, undefined, { providerID: "kilo", modelID: "next" })
    expect(bodies.map((item) => item.path)).toEqual(["/session/local/prompt_async"])
    expect(bodies[0]?.body.subagent).toEqual({ providerID: "kilo", modelID: "next" })
  })

  it("sends a reset with a command after a cloud import and omits an untouched choice", async () => {
    const { ctx, bodies } = wired()
    await send(ctx, "init", null)
    await send(ctx, "init")
    expect(bodies.map((item) => item.path)).toEqual(["/session/local/command", "/session/local/command"])
    expect(bodies[0]?.body).toHaveProperty("subagent", null)
    expect("subagent" in bodies[1]!.body).toBe(false)
  })
})
