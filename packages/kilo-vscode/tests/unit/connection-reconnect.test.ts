import { afterEach, describe, expect, jest, spyOn, test } from "bun:test"
import { cli, refused, until } from "../helpers/cli-transport"

const open: { dispose: () => void }[] = []

function start(...args: Parameters<typeof cli>) {
  const backend = cli(...args)
  open.push(backend)
  return backend
}

afterEach(() => {
  for (const item of open.splice(0)) item.dispose()
})

describe("KiloConnectionService event stream drops", () => {
  test.each(["close", "reset"] as const)("keeps serving the same client while a stream %s recovers", async (kind) => {
    const backend = start()
    const client = await backend.service.getClientAsync("/repo")
    backend.states.length = 0

    backend[kind]()
    await until(() => backend.states.length > 0, "the drop is reported")

    expect(backend.service.getConnectionState()).toBe("connecting")
    expect(backend.service.getClient()).toBe(client)
    expect(await backend.service.getClientAsync("/repo")).toBe(client)

    await until(() => backend.service.getConnectionState() === "connected", "the stream reopens")
    expect(backend.service.getClient()).toBe(client)
    expect(backend.opened()).toBe(2)
    expect(backend.server.starts).toBe(1)
    expect(backend.states.map((item) => item.state)).toEqual(["connecting", "connected"])
  })

  test("reports an outage once, after the stream fails to reopen three times, and then recovers", async () => {
    let down = false
    const backend = start((route) => {
      if (down && route === "/global/event") throw refused()
      return undefined
    })
    const client = await backend.service.getClientAsync("/repo")
    backend.states.length = 0

    down = true
    backend.close()
    await until(() => backend.service.getConnectionState() === "error", "the outage is reported")
    expect(backend.opened()).toBe(4)
    expect(backend.service.getConnectionError()?.message).toBe("fetch failed")
    expect(() => backend.service.getClient()).toThrow("Not connected")

    // The outage stays reported while the stream keeps failing, instead of flickering to "connecting".
    await until(() => backend.opened() >= 5, "another attempt runs")
    expect(backend.service.getConnectionState()).toBe("error")
    expect(backend.states.filter((item) => item.state === "error")).toHaveLength(1)

    down = false
    await until(() => backend.service.getConnectionState() === "connected", "the stream reopens")
    expect(backend.service.getClient()).toBe(client)
    expect(backend.service.getConnectionError()).toBeNull()
  }, 15_000)

  test("does not serve a client before the first event of a new connection", async () => {
    const ready = Promise.withResolvers<void>()
    const backend = start(async (route) => {
      if (route === "/global/event") await ready.promise
      return undefined
    })
    const pending = backend.service.connect("/repo")
    await until(() => backend.opened() === 1, "the stream is requested")
    expect(() => backend.service.getClient()).toThrow("Not connected")

    ready.resolve()
    await pending
    expect(backend.service.getClient()).toBeDefined()
  })

  test.each(["disconnect", "exit"] as const)(
    "drops the client on a server %s during a drop and connects again",
    async (kind) => {
      const backend = start()
      await backend.service.getClientAsync("/repo")
      backend.states.length = 0
      backend.close()
      await until(() => backend.states.length > 0, "the drop is reported")

      if (kind === "disconnect") backend.service.disconnect()
      if (kind === "exit") (backend.service as unknown as { handleServerExit(code: number): void }).handleServerExit(1)

      expect(backend.service.getConnectionState()).toBe("error")
      expect(() => backend.service.getClient()).toThrow("Not connected")

      backend.service.resume()
      await backend.service.connect("/repo")
      expect(backend.server.starts).toBe(2)
      expect(backend.service.getClient()).toBeDefined()
    },
  )
})

describe("KiloConnectionService health poll", () => {
  const POLL = 10_000

  /** Connect, then run health polls on fake time. `results` are the answers in order. */
  async function poll(results: ("ok" | "fail")[]) {
    const queue = [...results]
    const backend = start((route) => {
      if (route !== "/global/health") return undefined
      if (queue.shift() === "fail") throw refused()
      return Response.json({ healthy: true })
    })
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    const log = () => warn.mock.calls.map((args) => args.join(" ")).filter((line) => line.includes("Health"))
    jest.useFakeTimers()
    try {
      await backend.service.connect("/repo")
      backend.states.length = 0
      for (const _ of results) {
        // Feed the SSE heartbeat the way the server does, so only health decides the outcome.
        backend.beat()
        for (let i = 0; i < 50; i++) await Promise.resolve()
        jest.advanceTimersByTime(POLL)
        // Drain the health request and its reaction, which run on promises alone.
        for (let i = 0; i < 50; i++) await Promise.resolve()
      }
      return { states: backend.states.map((item) => item.state), lines: log() }
    } finally {
      jest.useRealTimers()
      warn.mockRestore()
    }
  }

  test("keeps the stream when up to two checks in a row fail", async () => {
    const result = await poll(["fail", "fail", "ok", "fail", "fail"])
    expect(result.states).toEqual([])
  })

  test("reopens the stream after three failed checks in a row and logs the network cause", async () => {
    const result = await poll(["fail", "fail", "fail"])
    expect(result.states).toEqual(["connecting"])
    expect(result.lines).toHaveLength(3)
    for (const line of result.lines) expect(line).toContain("ECONNREFUSED")
  })
})
