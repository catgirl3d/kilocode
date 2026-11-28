import assert from "node:assert/strict"
import { harness } from "./comment-harness"
import type { SessionContextValue } from "../../webview-ui/src/context/session-types"
import type { ExtensionMessage, SessionInfo, WebviewMessage } from "../../webview-ui/src/types/messages"

const { mount, wait, window } = await harness<{ type: string }>()

// The VS Code webview channel structured-clones every message, so a store proxy fails here too.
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

// Real providers only: the config comes from a configLoaded message like the host sends.
const { ServerProvider } = await import("../../webview-ui/src/context/server")
const { ConfigProvider } = await import("../../webview-ui/src/context/config")
const { NotificationsProvider } = await import("../../webview-ui/src/context/notifications")
const { ProviderProvider } = await import("../../webview-ui/src/context/provider")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { SessionProvider, useSession } = await import("../../webview-ui/src/context/session")
const { post } = await import("../../webview-ui/src/utils/webview-message")

const view = { value: undefined as SessionContextValue | undefined }
const Probe = () => {
  view.value = useSession()
  return null
}

const dispose = mount(() => (
  <DialogProvider>
    <ServerProvider>
      <ProviderProvider>
        <ConfigProvider>
          <NotificationsProvider>
            <SessionProvider>
              <Probe />
            </SessionProvider>
          </NotificationsProvider>
        </ConfigProvider>
      </ProviderProvider>
    </ServerProvider>
  </DialogProvider>
))

const settle = wait
const emit = async (message: ExtensionMessage) => {
  post(structuredClone(message))
  await settle()
}
const info = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  title: id,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...extra,
})

const failures: string[] = []
const check = async (id: string, fn: () => void | Promise<void>) => {
  try {
    await fn()
    console.log(`pass: ${id}`)
  } catch (error) {
    failures.push(`${id}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
const session = () => {
  const value = view.value
  assert(value, "Probe did not run")
  return value
}
const posted = (start: number) =>
  sent
    .slice(start)
    .filter((item): item is Extract<WebviewMessage, { type: "sendMessage" }> => item.type === "sendMessage")
const commands = (start: number) =>
  sent
    .slice(start)
    .filter((item): item is Extract<WebviewMessage, { type: "sendCommand" }> => item.type === "sendCommand")
const imports = (start: number) =>
  sent
    .slice(start)
    .filter((item): item is Extract<WebviewMessage, { type: "importAndSend" }> => item.type === "importAndSend")
// Send through the store and return the sendMessage request the host would receive.
const send = (text: string, origin?: string) => {
  const start = sent.length
  assert.equal(session().sendMessage(text, "kilo", "current", undefined, undefined, undefined, undefined, origin), true)
  const requests = posted(start)
  assert.equal(requests.length, 1, "one sendMessage request per send")
  return requests[0]!
}

const x = { providerID: "kilo", modelID: "next" }
const y = { providerID: "kilo", modelID: "current" }
const z = { providerID: "kilo", modelID: "recovered" }

try {
  await settle()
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
          current: { id: "current", name: "Current" },
          next: { id: "next", name: "Next" },
          settings: { id: "settings", name: "Settings" },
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
    config: { subagent_model: "kilo/settings" },
    features: { indexing: false, sandboxControls: false, backgroundSubagents: false, speechToText: false },
  })
  await emit({ type: "sessionsLoaded", sessions: [info("root"), info("other"), info("fresh")] })

  await check("untouched-session-omits-subagent", () => {
    session().setCurrentSessionID("root")
    assert.equal(session().subagent("root"), undefined, "a session starts untouched")
    const request = send("hello")
    assert.equal(request.sessionID, "root")
    assert.equal("subagent" in request, false, "an untouched session leaves the stored choice alone")
  })

  await check("pick-travels-with-the-next-prompt-and-writes-no-config", () => {
    const start = sent.length
    session().setSubagent("root", x)
    assert.deepEqual(session().subagent("root"), x)
    assert.deepEqual(session().subagent(), x, "no scope means the open session")
    assert.equal(
      sent.slice(start).some((item) => item.type === "updateConfig"),
      false,
      "picking a subagent model posts no config write",
    )
    assert.equal(sent.length, start, "picking a subagent model posts nothing until a prompt is sent")
    const request = send("with pick")
    assert.deepEqual(request.subagent, x)
    assert.equal(
      sent.slice(start).some((item) => item.type === "updateConfig"),
      false,
      "sending posts no config write",
    )
  })

  await check("pick-is-sent-with-every-prompt", () => {
    assert.deepEqual(send("again").subagent, x, "the choice stays with the session")
  })

  await check("reset-sends-null", () => {
    session().setSubagent("root", null)
    assert.equal(session().subagent("root"), null, "a reset is remembered as null, not as untouched")
    const request = send("after reset")
    assert.equal(request.subagent, null, "a reset tells the CLI to follow Settings again")
  })

  await check("picking-again-after-a-reset", () => {
    session().setSubagent("root", y)
    assert.deepEqual(send("picked again").subagent, y)
  })

  await check("two-sessions-keep-different-picks", () => {
    session().setSubagent("root", x)
    session().setSubagent("other", y)
    assert.deepEqual(session().subagent("root"), x)
    assert.deepEqual(session().subagent("other"), y)
    session().setCurrentSessionID("other")
    assert.deepEqual(send("other prompt").subagent, y)
    session().setCurrentSessionID("root")
    assert.deepEqual(send("root prompt").subagent, x)
  })

  await check("new-session-shows-the-settings-default", () => {
    assert.equal(session().subagent("fresh"), undefined, "an untouched session has no pick of its own")
    session().setCurrentSessionID("fresh")
    const request = send("fresh prompt")
    assert.equal("subagent" in request, false, "a new session sends nothing, so it follows Settings")
  })

  await check("session-update-recovers-an-untouched-pick", async () => {
    await emit({ type: "sessionsLoaded", sessions: [info("recovered", { subagent: z })] })
    assert.deepEqual(session().subagent("recovered"), z, "a reopened session shows its stored choice")
    await emit({ type: "sessionUpdated", session: info("late", { subagent: z }) })
    assert.deepEqual(session().subagent("late"), z, "an update names the stored choice")
  })

  await check("recovery-keeps-a-local-pick", async () => {
    session().setSubagent("local", x)
    await emit({ type: "sessionsLoaded", sessions: [info("local", { subagent: z })] })
    await emit({ type: "sessionUpdated", session: info("local", { subagent: z }) })
    assert.deepEqual(session().subagent("local"), x, "a local choice wins over the stored one")
    session().setSubagent("reset", null)
    await emit({ type: "sessionsLoaded", sessions: [info("reset", { subagent: z })] })
    assert.equal(session().subagent("reset"), null, "a local reset wins over the stored choice")
  })

  await check("recovery-ignores-a-null-subagent", async () => {
    await emit({ type: "sessionsLoaded", sessions: [info("nulled", { subagent: null })] })
    assert.equal(session().subagent("nulled"), undefined, "a session without a stored choice stays untouched")
  })

  await check("draft-pick-survives-promotion", async () => {
    session().setCurrentSessionID(undefined)
    await settle()
    session().setSubagent("pending:draft-a", x)
    const start = sent.length
    assert.equal(
      session().sendMessage("draft prompt", "kilo", "current", undefined, "pending:draft-a"),
      true,
      "the draft prompt is sent",
    )
    const request = posted(start)[0]!
    assert.equal(request.draftID, "pending:draft-a")
    assert.deepEqual(request.subagent, x, "the draft's pick goes with its first prompt")
    await emit({ type: "sessionCreated", session: info("promoted"), draftID: "pending:draft-a" })
    assert.deepEqual(session().subagent("promoted"), x, "the pick moves to the real session id")
    assert.equal(session().subagent("pending:draft-a"), undefined, "the draft scope is forgotten")
  })

  await check("composer-pick-goes-to-the-chat-it-starts-and-not-the-next-one", async () => {
    session().clearCurrentSession()
    await settle()
    assert.equal(session().subagent(), undefined, "the composer starts at the Settings default")

    // Pick in the composer, then send the first message of chat A.
    session().setSubagent(undefined, x)
    assert.deepEqual(session().subagent(), x, "the composer shows its own pick")
    const start = sent.length
    assert.equal(session().sendMessage("chat A", "kilo", "current"), true)
    const first = posted(start)[0]!
    assert.ok(first.draftID, "a no-session send mints a draft")
    assert.equal(first.sessionID, undefined)
    assert.deepEqual(first.subagent, x, "chat A's first prompt carries the composer pick")
    assert.equal(session().subagent("composer"), undefined, "the composer gave its pick to the draft")
    await emit({ type: "sessionCreated", session: info("chat-a"), draftID: first.draftID })
    assert.deepEqual(session().subagent("chat-a"), x, "chat A keeps the pick")

    // A fresh new chat starts from the Settings default again.
    session().clearCurrentSession()
    await settle()
    assert.equal(session().currentSessionID(), undefined, "a fresh chat has no session yet")
    assert.equal(session().subagent(), undefined, "the fresh chat shows the Settings default")
    const next = sent.length
    assert.equal(session().sendMessage("chat B", "kilo", "current"), true)
    const second = posted(next)[0]!
    assert.equal("subagent" in second, false, "the fresh chat's first prompt omits subagent")
    assert.notEqual(second.draftID, first.draftID)
  })

  await check("an-unsent-composer-pick-does-not-outlive-its-chat", async () => {
    session().clearCurrentSession()
    await settle()
    session().setSubagent(undefined, x)
    session().clearCurrentSession()
    await settle()
    assert.equal(session().subagent(), undefined, "clearing the chat drops the composer pick")
    session().setSubagent(undefined, x)
    session().createSession()
    await settle()
    assert.equal(session().subagent(), undefined, "creating a session drops the composer pick")
  })

  await check("deleted-session-forgets-its-pick", async () => {
    session().setSubagent("doomed", x)
    await emit({ type: "sessionDeleted", sessionID: "doomed" })
    assert.equal(session().subagent("doomed"), undefined, "a deleted session keeps nothing")
  })

  await check("command-carries-the-pick", () => {
    session().setCurrentSessionID("root")
    session().setSubagent("root", x)
    const start = sent.length
    assert.equal(session().sendCommand("init", "", "kilo", "current"), true)
    const request = commands(start)[0]
    assert.ok(request, "the command posts a sendCommand request")
    assert.deepEqual(request.subagent, x, "a command carries the session's pick")

    const goal = sent.length
    assert.equal(session().sendCommand("goal", "pause", "kilo", "current"), true)
    const control = commands(goal)[0]
    assert.ok(control, "the goal control posts a sendCommand request")
    assert.equal("subagent" in control, false, "a goal control leaves the pick out")
  })

  await check("composer-pick-goes-with-a-first-command", async () => {
    session().clearCurrentSession()
    await settle()
    session().setSubagent(undefined, x)
    const start = sent.length
    assert.equal(session().sendCommand("init", "", "kilo", "current"), true)
    const request = commands(start)[0]
    assert.ok(request?.draftID, "a no-session command mints a draft")
    assert.deepEqual(request.subagent, x, "the composer pick goes with the draft's first command")
  })

  await check("cloud-preview-sends-carry-the-pick", async () => {
    // A "cloud:" session id is what the store treats as a preview; the pick is keyed by that id.
    session().setCurrentSessionID("cloud:abc")
    await settle()
    session().setSubagent("cloud:abc", x)
    const start = sent.length
    assert.equal(session().sendMessage("hi", "kilo", "current"), true)
    const prompts = imports(start)
    assert.equal(prompts.length, 1, "a cloud preview send posts one importAndSend")
    assert.equal(prompts[0]?.cloudSessionId, "abc")
    assert.deepEqual(prompts[0]?.subagent, x, "a cloud preview prompt carries the pick")

    const commandStart = sent.length
    assert.equal(session().sendCommand("init", "", "kilo", "current"), true)
    const inits = imports(commandStart)
    assert.equal(inits.length, 1, "a cloud preview command posts one importAndSend")
    assert.equal(inits[0]?.command, "init")
    assert.deepEqual(inits[0]?.subagent, x, "a cloud preview command carries the pick")

    const pauseStart = sent.length
    assert.equal(session().sendCommand("goal", "pause", "kilo", "current"), true)
    const pauses = imports(pauseStart)
    assert.equal(pauses.length, 1, "a cloud preview goal control posts one importAndSend")
    assert.equal("subagent" in pauses[0]!, false, "a goal control leaves the pick out")
  })
} finally {
  dispose()
  await window.happyDOM.cancelAsync()
  await window.happyDOM.close()
}

assert.deepEqual(failures, [], failures.join("\n"))
