import assert from "node:assert/strict"
import { harness } from "./comment-harness"
import type { Config, WebviewMessage } from "../../webview-ui/src/types/messages"

const { mount, root, wait, window } = await harness<{ type: string }>()

const errors: unknown[] = []
window.addEventListener("error", (event) => {
  if (event instanceof window.ErrorEvent) errors.push(event.error)
})

// The VS Code webview channel structured-clones every message.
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

// Real providers only: config, agents and the session's pick come from the
// host messages and the real session store, never from hand-built contexts.
const { ServerProvider } = await import("../../webview-ui/src/context/server")
const { ProviderProvider } = await import("../../webview-ui/src/context/provider")
const { ConfigProvider } = await import("../../webview-ui/src/context/config")
const { NotificationsProvider } = await import("../../webview-ui/src/context/notifications")
const { SessionProvider, useSession } = await import("../../webview-ui/src/context/session")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { SubagentModelSelector } = await import("../../webview-ui/src/components/chat/SubagentModelSelector")
const { dict } = await import("../../webview-ui/src/i18n/en")
const { post } = await import("../../webview-ui/src/utils/webview-message")

const copy = {
  title: dict["settings.providers.subagentModel.title"],
  inherit: dict["settings.providers.subagentModel.inherit"],
  inheritHint: dict["settings.providers.subagentModel.inheritHint"],
  overrides: dict["settings.providers.subagentModel.overrides"],
  choice: dict["settings.providers.subagentModel.agentChoice"],
  fromSettings: dict["settings.providers.subagentModel.fromSettings"],
}

const chat = "ses_chat"
const next = { providerID: "kilo", modelID: "next" }

type Agent = { name: string; mode: "primary" | "subagent" | "all" }
type Options = { config?: Partial<Config>; agents?: Agent[]; blocked?: boolean }

const emit = async (data: { type: string } & Record<string, unknown>) => {
  post(structuredClone(data))
  await wait()
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 30))

async function open(options: Options = {}) {
  const ref = { value: undefined as ReturnType<typeof useSession> | undefined }
  const Probe = () => {
    ref.value = useSession()
    return null
  }
  const focus: Event[] = []
  const listener = (event: Event) => focus.push(event)
  window.addEventListener("focusPrompt", listener as never)
  const dispose = mount(() => (
    <DialogProvider>
      <ServerProvider>
        <ProviderProvider>
          <ConfigProvider>
            <NotificationsProvider>
              <SessionProvider>
                <Probe />
                <SubagentModelSelector sessionID={() => chat} blocked={options.blocked} />
              </SessionProvider>
            </NotificationsProvider>
          </ConfigProvider>
        </ProviderProvider>
      </ServerProvider>
    </DialogProvider>
  ))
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
          current: { id: "current", name: "Current Model", variants: { high: {}, medium: {}, low: {} } },
          next: { id: "next", name: "Next Model", variants: { medium: {}, low: {} } },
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
    config: options.config ?? {},
    features: { indexing: false, sandboxControls: false, backgroundSubagents: false, speechToText: false },
  })
  const agents = (options.agents ?? []).map((item) => ({ name: item.name, mode: item.mode }))
  await emit({ type: "agentsLoaded", agents, allAgents: agents, defaultAgent: "code" })
  await emit({ type: "modelSelectorExpandedLoaded", value: false })
  await emit({ type: "sessionsLoaded", sessions: [] })

  const session = () => {
    assert(ref.value, "the session context mounted")
    return ref.value
  }
  const button = () => {
    const found = root.querySelector<HTMLButtonElement>("button.subagent-model-selector-quick-open")
    assert.ok(found, "the quick subagent model selector renders its trigger")
    return found
  }
  const description = () => root.querySelector(".model-selector-assistive")?.textContent ?? ""
  const tooltip = async () => {
    const trigger = root.querySelector<HTMLElement>('[data-component="tooltip-trigger"]')
    assert.ok(trigger, "the quick selector wraps its trigger in a tooltip")
    trigger.dispatchEvent(new window.PointerEvent("pointerenter", { bubbles: true }) as unknown as Event)
    await wait()
    await pause()
    return [...document.querySelectorAll<HTMLElement>('[data-component="tooltip"]')].at(-1)?.textContent
  }
  const list = async () => {
    button().click()
    await wait()
    const body = document.querySelector<HTMLElement>(".model-selector-body")
    assert.ok(body, "the model list is open")
    return body
  }
  const press = async (body: HTMLElement, key: string) => {
    body.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }) as unknown as Event)
    await wait()
    await pause()
  }
  const close = () => {
    window.removeEventListener("focusPrompt", listener as never)
    dispose()
  }
  return { session, button, description, tooltip, list, press, focus, close }
}

const active = () => document.querySelector(".model-selector-search")?.getAttribute("aria-activedescendant") ?? ""
const writes = () => sent.filter((message) => message.type === "updateConfig" || message.type === "updateSetting")

try {
  const initial = await open()
  assert.equal(initial.button().disabled, false, "an idle quick selector is enabled")
  window.dispatchEvent(new window.CustomEvent("openModelPicker", { detail: {} }))
  await wait()
  assert.equal(
    document.querySelector(".model-selector-body"),
    null,
    "the /models command does not open the subagent model picker",
  )
  assert.ok(initial.button().querySelector("svg"), "the quick selector renders the subagent icon")
  assert.ok(
    initial.description().includes(copy.inheritHint),
    "without a Settings default the quick selector explains that subagents inherit the main model",
  )
  assert.ok(!initial.description().includes(copy.fromSettings), "no Settings default means nothing to name")
  assert.ok(!initial.description().includes(copy.overrides), "an unset model has no override note")
  assert.equal(
    await initial.tooltip(),
    `${copy.title}: ${copy.inherit} ${copy.inheritHint}`,
    "the quick selector tooltip names the current choice and hints",
  )
  initial.close()

  const settings = await open({ config: { subagent_model: "kilo/current" } })
  assert.equal(
    await settings.tooltip(),
    `${copy.title}: Current Model ${copy.fromSettings}`,
    "a chat that follows Settings names the Settings default and where it comes from",
  )
  assert.ok(!settings.description().includes(copy.inheritHint), "a Settings default replaces the inherit hint")
  settings.close()

  const own = await open({ config: { subagent_model: "kilo/current" } })
  own.session().setSubagent("ses_other", next)
  await wait()
  assert.equal(
    await own.tooltip(),
    `${copy.title}: Current Model ${copy.fromSettings}`,
    "another chat's pick does not show in this chat",
  )
  own.session().setSubagent(chat, next)
  await wait()
  assert.equal(
    await own.tooltip(),
    `${copy.title}: Next Model`,
    "the chat's own choice wins over the Settings default and drops the Settings hint",
  )
  own.session().setSubagent(chat, null)
  await wait()
  assert.equal(
    await own.tooltip(),
    `${copy.title}: Current Model ${copy.fromSettings}`,
    "a reset chat follows the Settings default again",
  )
  own.close()

  const filtered = await open({
    config: { subagent_model: "kilo/current", agent: { build: { model: "kilo/current" }, explore: {} } },
    agents: [
      { name: "build", mode: "primary" },
      { name: "explore", mode: "subagent" },
    ],
  })
  assert.ok(
    !filtered.description().includes(copy.overrides),
    "an agent model only counts for subagents with their own model",
  )
  filtered.close()

  const overrides = await open({
    config: { subagent_model: "kilo/current", agent: { explore: { model: "kilo/other" } } },
    agents: [{ name: "explore", mode: "subagent" }],
  })
  assert.ok(
    overrides.description().includes(copy.overrides),
    "the quick selector reports subagents with their own model",
  )
  overrides.close()

  const experiment = await open({
    config: { subagent_model: "kilo/current", experimental: { task_model_selection: true } },
  })
  assert.ok(
    experiment.description().includes(copy.choice),
    "the quick selector explains the experimental per-task model choice",
  )
  experiment.close()

  const choose = await open({ config: { subagent_model: "kilo/current", subagent_variant: "high" } })
  const body = await choose.list()
  const search = body.querySelector<HTMLInputElement>(".model-selector-search")
  assert.ok(search, "the model list has a search box")
  search.value = "Next Model"
  search.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event)
  await wait()
  await choose.press(body, "Enter")
  assert.deepEqual(choose.session().subagent(chat), next, "picking a model stores it as this chat's choice, model only")
  assert.deepEqual(writes(), [], "picking a model writes no config")
  assert.equal(choose.focus.length, 1, "picking a model returns focus to the prompt")
  choose.close()

  const clear = await open({ config: { subagent_model: "kilo/current" } })
  clear.session().setSubagent(chat, next)
  await wait()
  const list = await clear.list()
  for (let step = 0; step < 8 && !active().endsWith("clear"); step++) await clear.press(list, "ArrowUp")
  assert.equal(
    document.querySelector('[data-key="clear"]')?.textContent?.trim(),
    dict["settings.providers.subagentModel.useDefault"],
    "the clear option offers the Settings default",
  )
  await clear.press(list, "Enter")
  assert.equal(clear.session().subagent(chat), null, "clearing returns the chat to the Settings default")
  assert.deepEqual(writes(), [], "clearing writes no config")
  clear.close()

  const escape = await open({ config: { subagent_model: "kilo/current" } })
  const opened = await escape.list()
  await escape.press(opened, "Escape")
  assert.equal(escape.focus.length, 1, "closing the picker returns focus to the prompt")
  assert.equal(escape.session().subagent(chat), undefined, "closing the picker changes nothing")
  escape.close()

  const blocked = await open({ blocked: true })
  assert.equal(blocked.button().disabled, true, "a blocked prompt disables the quick selector")
  blocked.close()

  assert.deepEqual(errors, [])
} finally {
  await window.happyDOM.close()
}
