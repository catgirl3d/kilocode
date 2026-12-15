import { spyOn } from "bun:test"
import type * as vscode from "vscode"
import { KiloConnectionService, type ConnectionState } from "../../src/services/cli-backend/connection-service"

type Respond = (route: string, request: Request) => Response | undefined | Promise<Response | undefined>

const HELLO = new TextEncoder().encode(
  'data: {"directory":"/repo","payload":{"type":"server.connected","properties":{}}}\n\n',
)

/** The error Node's fetch rejects with: the reason is only in `cause`. */
export function refused() {
  const cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:52512"), { code: "ECONNREFUSED" })
  return new TypeError("fetch failed", { cause })
}

/**
 * A connection service talking to an in-memory CLI. It replaces process startup and the HTTP
 * transport, not the SDK client or the SSE lifecycle. `respond` may answer any route; the rest
 * get an event stream or an empty object.
 */
export function cli(respond: Respond = () => undefined) {
  const requests: string[] = []
  const streams: ReadableStreamDefaultController<Uint8Array>[] = []
  const states: { state: ConnectionState; error?: string }[] = []
  const transport = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(String(input), init)
        const route = new URL(request.url).pathname
        requests.push(`${request.method} ${route}`)
        const custom = await respond(route, request)
        if (custom) return custom
        if (route !== "/global/event") return Response.json({})
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(HELLO)
              streams.push(controller)
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        )
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  )
  const service = new KiloConnectionService({} as vscode.ExtensionContext)
  const server = {
    starts: 0,
    dispose: () => {},
    getInstance: () => null,
    getServer: async () => {
      server.starts++
      return { port: 52512, password: "test" }
    },
  }
  Object.assign(service, { serverManager: server })
  service.onStateChange((state, error) => states.push({ state, ...(error ? { error: error.message } : {}) }))

  return {
    service,
    requests,
    states,
    server,
    /** Event stream requests so far, one per SSE attempt. */
    opened: () => requests.filter((item) => item === "GET /global/event").length,
    /** Send one event on the open stream, like the server heartbeat. */
    beat: () => streams.at(-1)!.enqueue(HELLO),
    /** End the open event stream the way the server closing the connection does. */
    close: () => streams.at(-1)!.close(),
    /** Break the open event stream the way a reset socket does. */
    reset: () => streams.at(-1)!.error(new TypeError("terminated", { cause: new Error("other side closed") })),
    dispose: () => {
      service.dispose()
      transport.mockRestore()
    },
  }
}

/** Resolve once `check` holds; fail with `label` instead of hanging. */
export async function until(check: () => boolean, label: string, limit = 4_000) {
  const end = Date.now() + limit
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting until ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
