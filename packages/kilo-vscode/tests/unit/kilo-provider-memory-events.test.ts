import { describe, expect, it } from "bun:test"
import type { KiloClient } from "@kilocode/sdk/v2/client"

// vscode mock is provided by the shared preload (tests/setup/vscode-mock.ts)
const { KiloProvider } = await import("../../src/KiloProvider")

type Internals = {
  currentSession: { id: string } | null
  trackedSessionIds: Set<string>
  webview: { postMessage(message: unknown): Promise<unknown> } | null
  handleEvent(event: unknown, directory?: string): void
  memory: { idle(): Promise<void> }
}

function status(root: string) {
  return {
    root: `${root}/.kilo/memory`,
    state: {
      enabled: true,
      autoConsolidate: true,
      stats: {
        lastInjectedSessionID: "",
        lastInjectedTokens: 0,
        lastOperationCount: 0,
      },
    },
    index: { estimatedTokens: 0 },
  }
}

describe("KiloProvider memory events", () => {
  it("forwards captures only to their session and suppresses turn-close saved details", async () => {
    const posts: unknown[] = []
    const client = {
      memory: {
        status: async (input: { directory: string }) => ({ data: status(input.directory) }),
      },
    } as unknown as KiloClient
    const provider = new KiloProvider(
      {} as never,
      {
        getClient: () => client,
      } as never,
    )
    const item = provider as unknown as Internals
    item.webview = { postMessage: async (message) => posts.push(message) }
    item.currentSession = { id: "ses_active" }
    item.trackedSessionIds.add("ses_active")
    item.trackedSessionIds.add("ses_bg")
    provider.setSessionDirectory("ses_active", "/repo")
    provider.setSessionDirectory("ses_bg", "/repo")

    const capture = {
      sessionID: "ses_bg",
      messageID: "msg_capture",
      at: 123,
      status: "done",
      items: [],
      skipped: [],
      tokens: 0,
    }
    const detail = { type: "saved", message: "Saved project memory" }
    item.handleEvent(
      {
        type: "memory.updated",
        properties: {
          sessionID: "ses_bg",
          consolidation: { trigger: "turn-close" },
          detail,
        },
      },
      "/repo",
    )
    item.handleEvent(
      {
        type: "memory.status",
        properties: {
          sessionID: "ses_bg",
          consolidation: { trigger: "turn-close" },
          detail,
          capture,
        },
      },
      "/repo",
    )
    await item.memory.idle()

    expect(posts.filter((message) => (message as { type?: string }).type === "memoryEvent")).toEqual([])
    expect(posts.filter((message) => (message as { type?: string }).type === "memoryCapture")).toEqual([
      { type: "memoryCapture", sessionID: "ses_bg", capture },
    ])
    expect(posts).not.toContainEqual(expect.objectContaining({ type: "memoryCapture", sessionID: "ses_active" }))
  })

  it("keeps explicit saved details forwarded", async () => {
    const posts: unknown[] = []
    const client = {
      memory: {
        status: async (input: { directory: string }) => ({ data: status(input.directory) }),
      },
    } as unknown as KiloClient
    const provider = new KiloProvider(
      {} as never,
      {
        getClient: () => client,
      } as never,
    )
    const item = provider as unknown as Internals
    item.webview = { postMessage: async (message) => posts.push(message) }
    item.currentSession = { id: "ses_active" }
    item.trackedSessionIds.add("ses_active")
    provider.setSessionDirectory("ses_active", "/repo")

    const detail = { type: "saved", message: "Explicit save" }
    item.handleEvent(
      {
        type: "memory.updated",
        properties: {
          sessionID: "ses_active",
          consolidation: { trigger: "explicit" },
          detail,
        },
      },
      "/repo",
    )
    await item.memory.idle()

    expect(posts).toContainEqual({ type: "memoryEvent", sessionID: "ses_active", detail })
  })

  it("finishes a capture it showed checking after the session is untracked", async () => {
    const posts: unknown[] = []
    const client = {
      memory: {
        status: async (input: { directory: string }) => ({ data: status(input.directory) }),
      },
    } as unknown as KiloClient
    const provider = new KiloProvider(
      {} as never,
      {
        getClient: () => client,
      } as never,
    )
    const item = provider as unknown as Internals
    item.webview = { postMessage: async (message) => posts.push(message) }
    item.currentSession = { id: "ses_active" }
    item.trackedSessionIds.add("ses_active")
    item.trackedSessionIds.add("ses_bg")
    provider.setSessionDirectory("ses_bg", "/worktree")

    const capture = { sessionID: "ses_bg", messageID: "msg_bg", at: 1, items: [], skipped: [], tokens: 0 }
    const checking = { ...capture, status: "checking" }
    const done = { ...capture, status: "done", at: 2 }
    item.handleEvent({ type: "memory.status", properties: { sessionID: "ses_bg", capture: checking } }, "/worktree")
    item.trackedSessionIds.delete("ses_bg")
    item.handleEvent({ type: "memory.status", properties: { sessionID: "ses_bg", capture: done } }, "/worktree")
    item.handleEvent({ type: "memory.status", properties: { sessionID: "ses_bg", capture: done } }, "/worktree")
    await item.memory.idle()

    expect(posts.filter((message) => (message as { type?: string }).type === "memoryCapture")).toEqual([
      { type: "memoryCapture", sessionID: "ses_bg", capture: checking },
      { type: "memoryCapture", sessionID: "ses_bg", capture: done },
    ])
  })

  it("does not forward captures of an untracked session from another directory", async () => {
    const posts: unknown[] = []
    const client = {
      memory: {
        status: async (input: { directory: string }) => ({ data: status(input.directory) }),
      },
    } as unknown as KiloClient
    const provider = new KiloProvider(
      {} as never,
      {
        getClient: () => client,
      } as never,
    )
    const item = provider as unknown as Internals
    item.webview = { postMessage: async (message) => posts.push(message) }
    item.currentSession = { id: "ses_active" }
    item.trackedSessionIds.add("ses_active")

    const capture = { sessionID: "ses_other", messageID: "msg_other", at: 1, items: [], skipped: [], tokens: 0 }
    item.handleEvent(
      { type: "memory.status", properties: { sessionID: "ses_other", capture: { ...capture, status: "done" } } },
      "/worktree",
    )
    await item.memory.idle()

    expect(posts).not.toContainEqual(expect.objectContaining({ type: "memoryCapture" }))
  })

  it("routes tracked background memory events to their session directory", async () => {
    const calls: string[] = []
    const posts: unknown[] = []
    const client = {
      memory: {
        status: async (input: { directory: string }) => {
          calls.push(input.directory)
          return { data: status(input.directory) }
        },
      },
    } as unknown as KiloClient
    const provider = new KiloProvider(
      {} as never,
      {
        getClient: () => client,
      } as never,
    )
    const item = provider as unknown as Internals
    item.webview = { postMessage: async (message) => posts.push(message) }
    item.currentSession = { id: "ses_active" }
    item.trackedSessionIds.add("ses_active")
    item.trackedSessionIds.add("ses_bg")
    provider.setSessionDirectory("ses_bg", "/worktree")

    item.handleEvent(
      {
        type: "memory.updated",
        properties: {
          sessionID: "ses_bg",
          detail: { type: "saved", message: "Saved project memory" },
        },
      },
      "/worktree",
    )
    await item.memory.idle()

    expect(posts).toContainEqual({
      type: "memoryEvent",
      sessionID: "ses_bg",
      detail: { type: "saved", message: "Saved project memory" },
    })
    expect(posts).toContainEqual(expect.objectContaining({ type: "memoryLoaded", sessionID: "ses_bg" }))
    expect(posts).not.toContainEqual(expect.objectContaining({ type: "memoryEvent", sessionID: "ses_active" }))
    expect(calls).toEqual(["/worktree"])
  })

  it("also refreshes the active session for same-directory memory events", async () => {
    const calls: string[] = []
    const posts: unknown[] = []
    const client = {
      memory: {
        status: async (input: { directory: string }) => {
          calls.push(input.directory)
          return { data: status(input.directory) }
        },
      },
    } as unknown as KiloClient
    const provider = new KiloProvider(
      {} as never,
      {
        getClient: () => client,
      } as never,
    )
    const item = provider as unknown as Internals
    item.webview = { postMessage: async (message) => posts.push(message) }
    item.currentSession = { id: "ses_active" }
    item.trackedSessionIds.add("ses_active")
    item.trackedSessionIds.add("ses_bg")
    provider.setSessionDirectory("ses_active", "/repo")
    provider.setSessionDirectory("ses_bg", "/repo")

    item.handleEvent(
      {
        type: "memory.updated",
        properties: {
          sessionID: "ses_bg",
          detail: { type: "saved", message: "Saved project memory" },
        },
      },
      "/repo",
    )
    await item.memory.idle()

    expect(posts).toContainEqual({
      type: "memoryEvent",
      sessionID: "ses_bg",
      detail: { type: "saved", message: "Saved project memory" },
    })
    expect(posts).toContainEqual({
      type: "memoryEvent",
      sessionID: "ses_active",
      detail: { type: "saved", message: "Saved project memory" },
    })
    expect(posts).toContainEqual(expect.objectContaining({ type: "memoryLoaded", sessionID: "ses_bg" }))
    expect(posts).toContainEqual(expect.objectContaining({ type: "memoryLoaded", sessionID: "ses_active" }))
    expect(calls).toEqual(["/repo", "/repo"])
  })

  it("refreshes status without forwarding transient memory errors", async () => {
    const calls: string[] = []
    const posts: unknown[] = []
    const client = {
      memory: {
        status: async (input: { directory: string }) => {
          calls.push(input.directory)
          return { data: status(input.directory) }
        },
      },
    } as unknown as KiloClient
    const provider = new KiloProvider(
      {} as never,
      {
        getClient: () => client,
      } as never,
    )
    const item = provider as unknown as Internals
    item.webview = { postMessage: async (message) => posts.push(message) }
    item.currentSession = { id: "ses_active" }
    item.trackedSessionIds.add("ses_active")
    provider.setSessionDirectory("ses_active", "/repo")

    item.handleEvent(
      {
        type: "memory.error",
        properties: { sessionID: "ses_active", reason: "transient" },
      },
      "/repo",
    )
    await item.memory.idle()

    expect(posts).not.toContainEqual(expect.objectContaining({ type: "memoryEvent" }))
    expect(posts).toContainEqual(expect.objectContaining({ type: "memoryLoaded", sessionID: "ses_active" }))
    expect(calls).toEqual(["/repo"])
  })

  it("uses the project directory when toggling memory", async () => {
    const calls: unknown[] = []
    const client = {
      memory: {
        status: async (input: { directory: string }) => {
          calls.push(["status", input.directory])
          return { data: status(input.directory) }
        },
        disable: async (input: { directory: string }) => {
          calls.push(["disable", input.directory])
          return { data: { root: `${input.directory}/.kilo/memory`, state: status(input.directory).state } }
        },
      },
    } as unknown as KiloClient
    const posts: unknown[] = []
    const provider = new KiloProvider(
      {} as never,
      {
        getClient: () => client,
      } as never,
      undefined,
      { projectDirectory: "/repo/project" },
    )
    const item = provider as unknown as Internals
    item.webview = { postMessage: async (message) => posts.push(message) }
    item.currentSession = { id: "ses_active" }

    await provider.toggleMemory("ses_active")

    expect(calls).toEqual([
      ["status", "/repo/project"],
      ["disable", "/repo/project"],
      ["status", "/repo/project"],
    ])
    expect(posts).toContainEqual(expect.objectContaining({ type: "memoryLoaded", sessionID: "ses_active" }))
  })
})
