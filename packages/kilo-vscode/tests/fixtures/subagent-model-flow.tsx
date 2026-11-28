import assert from "node:assert/strict"
import { harness } from "./comment-harness"
import type { WebviewMessage } from "../../webview-ui/src/types/messages"

const { mount, root, wait, window } = await harness<{ type: string }>()

// The VS Code webview channel structured-clones every message, so a value it
// cannot clone (such as a store proxy) throws here exactly as it does in VS Code.
const sent: WebviewMessage[] = []
Object.assign(globalThis, {
  acquireVsCodeApi: () => ({
    postMessage: (message: WebviewMessage) => {
      sent.push(structuredClone(message))
    },
    getState: () => undefined,
    setState: () => {},
  }),
})

const { ServerProvider } = await import("../../webview-ui/src/context/server")
const { ProviderProvider } = await import("../../webview-ui/src/context/provider")
const { ConfigProvider } = await import("../../webview-ui/src/context/config")
const { NotificationsProvider } = await import("../../webview-ui/src/context/notifications")
const { SessionProvider, useSession } = await import("../../webview-ui/src/context/session")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { SubagentModelSelector } = await import("../../webview-ui/src/components/chat/SubagentModelSelector")
const { post } = await import("../../webview-ui/src/utils/webview-message")

const ref = { value: undefined as ReturnType<typeof useSession> | undefined }
const Probe = () => {
  ref.value = useSession()
  return null
}
const session = () => {
  assert(ref.value, "the session context mounted")
  return ref.value
}
const current = () => session().currentSessionID()

mount(() => (
  <DialogProvider>
    <ServerProvider>
      <ProviderProvider>
        <ConfigProvider>
          <NotificationsProvider>
            <SessionProvider>
              <Probe />
              <SubagentModelSelector sessionID={current} />
            </SessionProvider>
          </NotificationsProvider>
        </ConfigProvider>
      </ProviderProvider>
    </ServerProvider>
  </DialogProvider>
))

const emit = async (data: { type: string } & Record<string, unknown>) => {
  post(structuredClone(data))
  await wait()
}
const stamp = "2026-01-01T00:00:00.000Z"
const info = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: id,
  createdAt: stamp,
  updatedAt: stamp,
  ...extra,
})

type Of<T extends WebviewMessage["type"]> = Extract<WebviewMessage, { type: T }>
const after = <T extends WebviewMessage["type"]>(start: number, type: T) =>
  sent.slice(start).filter((item): item is Of<T> => item.type === type)

// Send the way the prompt box does, and return what the host receives.
const message = (text: string) => {
  const start = sent.length
  assert.equal(session().sendMessage(text, "kilo", "current"), true, `"${text}" was accepted`)
  const requests = after(start, "sendMessage")
  assert.equal(requests.length, 1, `"${text}" reached the host`)
  return requests[0]!
}
const command = (name: string, args = "") => {
  const start = sent.length
  assert.equal(session().sendCommand(name, args, "kilo", "current"), true, `/${name} was accepted`)
  const requests = after(start, "sendCommand")
  assert.equal(requests.length, 1, `/${name} reached the host`)
  return requests[0]!
}

// Drive the real picker the way a user does: open it, search or move, confirm.
const open = async () => {
  const button = root.querySelector<HTMLButtonElement>("button.subagent-model-selector-quick-open")
  assert.ok(button, "the quick subagent model selector renders")
  button.click()
  await wait()
  const body = document.querySelector<HTMLElement>(".model-selector-body")
  assert.ok(body, "the model list is open")
  return body
}
const press = async (body: HTMLElement, key: string) => {
  body.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }) as unknown as Event)
  await wait()
}
const active = () => document.querySelector(".model-selector-search")?.getAttribute("aria-activedescendant") ?? ""
const choose = async (name: string) => {
  const body = await open()
  const search = body.querySelector<HTMLInputElement>(".model-selector-search")
  assert.ok(search, "the model list has a search box")
  search.value = name
  search.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event)
  await wait()
  await press(body, "Enter")
}
const reset = async () => {
  const body = await open()
  for (let step = 0; step < 8 && !active().endsWith("clear"); step++) await press(body, "ArrowUp")
  assert.ok(active().endsWith("clear"), "the list reaches Use Settings default")
  await press(body, "Enter")
}

const next = { providerID: "kilo", modelID: "next" }
const stored = { providerID: "kilo", modelID: "stored" }

await wait()
await emit({ type: "ready", serverInfo: { port: 1 } })
await emit({ type: "connectionState", state: "connected" })
await emit({
  type: "providersLoaded",
  ready: true,
  providers: {
    kilo: {
      id: "kilo",
      name: "Kilo",
      models: {
        current: { id: "current", name: "Current Model" },
        next: { id: "next", name: "Next Model" },
        stored: { id: "stored", name: "Stored Model" },
      },
    },
  },
  connected: ["kilo"],
  defaults: {},
  defaultSelection: { providerID: "kilo", modelID: "current" },
  authMethods: {},
  authStates: {},
})
await emit({
  type: "configLoaded",
  config: { subagent_model: "kilo/current" },
  features: { indexing: false, sandboxControls: false, backgroundSubagents: false, speechToText: false },
})
await emit({ type: "modelSelectorExpandedLoaded", value: false })
await emit({ type: "sessionsLoaded", sessions: [info("root"), info("other", { subagent: stored })] })
session().setCurrentSessionID("root")
await wait()

// A chat nobody touched leaves the stored choice alone.
assert.equal("subagent" in message("untouched"), false, "an untouched chat sends no subagent field")

// Picking in the real selector reaches the host with the next prompt and command.
await choose("Next Model")
assert.deepEqual(message("after pick").subagent, next, "the prompt carries the model picked in the selector")
assert.deepEqual(command("init").subagent, next, "a command carries the model picked in the selector")
assert.equal("subagent" in command("goal", "pause"), false, "a goal control leaves the choice out")
assert.equal(
  sent.some((item) => item.type === "updateConfig"),
  false,
  "picking a subagent model never writes config",
)

// "Use Settings default" in the real selector sends a reset.
await reset()
const cleared = message("after reset")
assert.ok("subagent" in cleared, "a reset is sent, not dropped")
assert.equal(cleared.subagent, null, "a reset returns the chat to the Settings default")

// A chat whose choice came back from the CLI (after a reload) keeps sending it.
session().setCurrentSessionID("other")
await wait()
assert.deepEqual(message("recovered").subagent, stored, "a recovered choice is sent from that chat")

// A pick in a new chat goes with its first prompt.
session().clearCurrentSession()
await wait()
await choose("Next Model")
const first = message("first prompt")
assert.ok(first.draftID, "a new chat sends from a draft")
assert.deepEqual(first.subagent, next, "the first prompt of a new chat carries its pick")
