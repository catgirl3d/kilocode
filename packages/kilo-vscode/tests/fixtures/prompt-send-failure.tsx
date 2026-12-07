import assert from "node:assert/strict"
import { harness } from "./comment-harness"
import type { WebviewMessage } from "../../webview-ui/src/types/messages"

const { root, wait, window } = await harness<{ type: string }>()
Object.assign(globalThis, { localStorage: window.localStorage, sessionStorage: window.sessionStorage })

// The VS Code webview channel structured-clones every message and throws when it
// cannot. `refuse` makes it throw for the next prompt, the way it did for a store proxy.
const sent: WebviewMessage[] = []
const channel = { refuse: false }
Object.assign(globalThis, {
  acquireVsCodeApi: () => ({
    postMessage: (message: WebviewMessage) => {
      if (channel.refuse && (message.type === "sendMessage" || message.type === "sendCommand")) {
        throw new DOMException("The object can not be cloned.", "DataCloneError")
      }
      sent.push(structuredClone(message))
    },
    getState: () => undefined,
    setState: () => {},
  }),
})

// The production provider tree and the real prompt box.
const { render } = await import("solid-js/web")
const { ProviderShell } = await import("../../webview-ui/src/context/provider-shell")
const { useSession } = await import("../../webview-ui/src/context/session")
const { PromptInput } = await import("../../webview-ui/src/components/chat/PromptInput")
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

const dispose = render(
  () => (
    <ProviderShell.Root>
      <ProviderShell.Session>
        <ProviderShell.Chat>
          <Probe />
          <PromptInput />
        </ProviderShell.Chat>
      </ProviderShell.Session>
    </ProviderShell.Root>
  ),
  root,
)

const emit = async (data: { type: string } & Record<string, unknown>) => {
  post(structuredClone(data))
  await wait()
}
const flush = async () => {
  const tick = Promise.withResolvers<void>()
  setTimeout(tick.resolve, 0)
  await tick.promise
  await wait()
}
const stamp = "2026-01-01T00:00:00.000Z"

try {
  await wait()
  await emit({ type: "ready", serverInfo: { port: 1 } })
  await emit({ type: "connectionState", state: "connected" })
  await emit({
    type: "providersLoaded",
    ready: true,
    providers: { test: { id: "test", name: "Test", models: { current: { id: "current", name: "Current Model" } } } },
    connected: ["test"],
    defaults: {},
    defaultSelection: { providerID: "test", modelID: "current" },
    authMethods: {},
    authStates: {},
  })
  await emit({
    type: "configLoaded",
    config: { model: "test/current" },
    features: { indexing: false, sandboxControls: false, backgroundSubagents: false, speechToText: false },
  })
  await emit({
    type: "agentsLoaded",
    agents: [{ name: "code", mode: "primary" }],
    allAgents: [{ name: "code", mode: "primary" }],
    defaultAgent: "code",
  })
  await emit({ type: "sessionsLoaded", sessions: [{ id: "ses_a", title: "A", createdAt: stamp, updatedAt: stamp }] })
  session().setCurrentSessionID("ses_a")
  await flush()

  const input = root.querySelector<HTMLTextAreaElement>("textarea.prompt-input")
  assert.ok(input, "the prompt box renders")
  const send = root.querySelector<HTMLButtonElement>(".prompt-input-hint-actions button[data-icon='send']")
  assert.ok(send, "the send button renders")

  const before = session().messages().length
  channel.refuse = true
  const text = "and one more"
  input.value = text
  input.dispatchEvent(new window.InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }) as never)
  await wait()
  send.click()
  await flush()
  await flush()

  assert.equal(
    sent.some((message) => message.type === "sendMessage"),
    false,
    "the refused prompt never reached the host",
  )
  assert.equal(session().messages().length, before, "a prompt the channel refused leaves no bubble behind")
  assert.equal(session().submitting(), false, "a prompt the channel refused leaves no Thinking state behind")
  assert.equal(input.value, text, "the refused prompt stays in the prompt box")
  const toast = document.querySelector<HTMLElement>('[data-component="toast"][data-variant="error"]')
  assert.ok(toast, `the refused prompt shows an error toast: ${document.body.textContent}`)
  assert.ok(
    toast.querySelector("[data-slot='toast-description']")?.textContent?.includes("can not be cloned"),
    `the toast names the channel error: ${toast.textContent}`,
  )

  // A refused command is undone the same way.
  const count = session().messages().length
  assert.equal(session().sendCommand("init", "", "test", "current"), false, "a refused command reports failure")
  await flush()
  assert.equal(session().messages().length, count, "a command the channel refused leaves no bubble behind")
  assert.equal(session().submitting(), false, "a command the channel refused leaves no Thinking state behind")

  // Once the channel carries messages again, the same draft goes out.
  channel.refuse = false
  send.click()
  await flush()
  await flush()
  const delivered = sent.filter((message) => message.type === "sendMessage")
  assert.equal(delivered.length, 1, "the kept draft is sent on the next try")
  assert.equal(delivered[0]?.type === "sendMessage" ? delivered[0].text : undefined, text)
} finally {
  dispose()
  await window.happyDOM.close()
}
