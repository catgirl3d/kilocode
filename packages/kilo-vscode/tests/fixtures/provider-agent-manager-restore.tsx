/** @jsxImportSource solid-js */
import assert from "node:assert/strict"
import { Window } from "happy-dom"
import type { Message, WebviewMessage } from "../../webview-ui/src/types/messages"

const window = new Window({ url: "http://localhost" })
window.document.write("<!doctype html><html><head></head><body></body></html>")
Object.defineProperty(window, "origin", { value: window.location.origin })
Object.defineProperty(window.document, "hasFocus", { value: () => true })

const sent: WebviewMessage[] = []
const fallback: Array<{ id: number; active: boolean; run: () => void }> = []
const api = {
  postMessage: (message: WebviewMessage) => {
    sent.push(message)
  },
  getState: () => undefined,
  setState: () => {},
}

Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  localStorage: window.localStorage,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLHeadElement: window.HTMLHeadElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  SVGElement: window.SVGElement,
  MutationObserver: window.MutationObserver,
  IntersectionObserver: window.IntersectionObserver,
  ResizeObserver: window.ResizeObserver,
  CustomEvent: window.CustomEvent,
  customElements: window.customElements,
  Event: window.Event,
  MessageEvent: window.MessageEvent,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  getComputedStyle: window.getComputedStyle.bind(window),
  acquireVsCodeApi: () => api,
})

const root = document.createElement("div")

const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout
let timer = 0
globalThis.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
  if (delay === 3000) {
    const id = ++timer
    fallback.push({ id, active: true, run: callback as () => void })
    return id as unknown as ReturnType<typeof setTimeout>
  }
  return realSetTimeout(callback, delay, ...args)
}) as typeof setTimeout
globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
  const found = fallback.find((item) => item.id === (id as unknown as number))
  if (found) found.active = false
  else realClearTimeout(id)
}) as typeof clearTimeout

const { render } = await import("solid-js/web")
const { AgentManagerApp } = await import("../../webview-ui/agent-manager/AgentManagerApp")
const { post } = await import("../../webview-ui/src/utils/webview-message")

const wait = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

const emit = async (message: Parameters<typeof post>[0]) => {
  post(message)
  await wait()
}

const count = () => sent.filter((item) => item.type === "requestProviders").length

const runFallback = () => {
  const before = count()
  for (const item of fallback) {
    if (!item.active) continue
    item.run()
    if (count() > before) return true
  }
  return false
}

const mount = async () => {
  sent.length = 0
  fallback.length = 0
  root.replaceChildren()
  const dispose = render(() => <AgentManagerApp />, root)
  await wait()
  return dispose
}

const info = (id: string) => ({
  id,
  title: id,
  parentID: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
})

const state = (sessionID: string, projectId = "project-a", present = true) => ({
  type: "agentManager.state" as const,
  projectId,
  worktrees: [],
  sessions: present ? [{ ...info(sessionID), worktreeId: null }] : [],
  activeTarget: { projectId, kind: "session" as const, sessionId: sessionID },
  isGitRepo: true,
})

const message: Message = {
  id: "restored-message",
  sessionID: "local-session",
  role: "user",
  createdAt: "2026-01-01T00:00:00.000Z",
  parts: [{ type: "text", id: "restored-part", text: "restored message" }],
}

document.body.append(root)
let dispose: (() => void) | undefined
try {
  dispose = await mount()
  assert.equal(count(), 0, "AM defers its initial catalog request")
  assert.equal(
    fallback.some((item) => item.active),
    true,
    "AM keeps the existing 3-second fallback",
  )
  await emit({ type: "extensionDataReady" })
  assert.equal(count(), 0, "early ready does not bypass restore")
  assert.equal(
    fallback.some((item) => item.active),
    true,
    "early ready does not remove the fallback",
  )
  await emit({ type: "connectionState", state: "connected" })
  await emit(state("local-session"))
  assert.equal(count(), 0, "state only starts message restore")
  assert.equal(
    sent.some((item) => item.type === "loadMessages" && item.sessionID === "local-session"),
    true,
    "AM requests the restored transcript",
  )
  assert.equal(runFallback(), true, "fallback releases the gate before the page is applied")
  assert.equal(count(), 1, "fallback sends one initial request")
  await emit({ type: "messagesLoaded", sessionID: "local-session", mode: "replace", messages: [message] })
  dispose?.()

  dispose = await mount()
  await emit(state("missing-session", "project-a", false))
  assert.equal(count(), 1, "an empty state does not hold the catalog")
  dispose?.()

  dispose = await mount()
  await emit({ type: "agentManager.state", projectId: "project-a", worktrees: [], sessions: [], isGitRepo: true })
  assert.equal(count(), 1, "a state without an active target does not hold the catalog")
  dispose?.()

  dispose = await mount()
  await emit({ type: "connectionState", state: "connected" })
  await emit(state("local-session"))
  await emit({ type: "providersReset" })
  assert.equal(count(), 1, "a project reset releases restore")
  dispose?.()

  dispose = await mount()
  await emit({ type: "connectionState", state: "connected" })
  await emit(state("local-session"))
  await emit({ type: "error", message: "unrelated error" })
  assert.equal(count(), 0, "an unrelated error does not release restore")
  await emit({
    type: "sessionError",
    eventID: "restore-error",
    sessionID: "local-session",
    error: { name: "LoadError" },
  })
  assert.equal(count(), 1, "an error for the restored session releases the catalog")
  dispose?.()

  dispose = await mount()
  await emit({ type: "connectionState", state: "connected" })
  await emit(state("local-session"))
  await emit({ type: "agentManager.revealSession", projectId: "project-a", sessionId: "other-session" })
  assert.equal(count(), 1, "switching sessions releases the catalog")
  dispose?.()

  dispose = await mount()
  await emit({ type: "extensionDataReady" })
  await emit({ type: "connectionState", state: "connected" })
  await emit(state("local-session"))
  await emit({ type: "messagesLoaded", sessionID: "local-session", mode: "prepend", messages: [message] })
  assert.equal(count(), 0, "prepend does not release restore")
  await emit({ type: "messagesLoaded", sessionID: "local-session", mode: "replace", messages: [message] })
  assert.equal(count(), 1, "the first applied page starts the catalog")
  await emit({ type: "extensionDataReady" })
  assert.equal(count(), 1, "early ready is consumed once")
  assert.equal(runFallback(), true, "the existing fallback retries before a response")
  assert.equal(count(), 2, "the fallback sends one retry")
  await emit({
    type: "providersLoaded",
    providers: {},
    connected: [],
    defaults: {},
    ready: true,
    defaultSelection: { providerID: "kilo", modelID: "kilo-auto/free" },
  })
  assert.equal(runFallback(), false, "a loaded catalog is not retried")
  assert.equal(count(), 2, "a loaded catalog does not add a request")
} finally {
  dispose?.()
  globalThis.setTimeout = realSetTimeout
  globalThis.clearTimeout = realClearTimeout
  await window.happyDOM.close()
}

process.exit(0)
