/** @jsxImportSource solid-js */
import assert from "node:assert/strict"
import { Window } from "happy-dom"

const window = new Window({ url: "http://localhost" })
window.document.write("<!doctype html><html><head></head><body></body></html>")
Object.defineProperty(window, "origin", { value: window.location.origin })
Object.defineProperty(window.document, "hasFocus", { value: () => true })

const outbound: unknown[] = []
const api = {
  postMessage: (message: unknown) => outbound.push(message),
  getState: () => undefined,
  setState: () => {},
}

Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  localStorage: window.localStorage,
  sessionStorage: window.sessionStorage,
  Node: window.Node,
  NodeFilter: window.NodeFilter,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  MutationObserver: window.MutationObserver,
  ResizeObserver: window.ResizeObserver,
  CustomEvent: window.CustomEvent,
  Event: window.Event,
  KeyboardEvent: window.KeyboardEvent,
  MouseEvent: window.MouseEvent,
  PointerEvent: window.PointerEvent,
  MessageEvent: window.MessageEvent,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  getComputedStyle: window.getComputedStyle.bind(window),
  acquireVsCodeApi: () => api,
})

const { render } = await import("solid-js/web")
const { post } = await import("../../webview-ui/src/utils/webview-message")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { LanguageContext } = await import("../../webview-ui/src/context/language")
const { dict } = await import("../../webview-ui/src/i18n/en")
const SoundMapSettings = (await import("../../webview-ui/src/components/settings/SoundMapSettings")).default

const strings: Record<string, string> = dict
const t = (key: string) => strings[key] ?? key
const language = {
  locale: () => "en" as const,
  setLocale: () => {},
  userOverride: () => "" as const,
  t,
}

async function settle() {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await window.happyDOM.waitUntilComplete()
  }
}

const root = document.createElement("div")
document.body.append(root)
const dispose = render(
  () => (
    <VSCodeProvider>
      <LanguageContext.Provider value={language}>
        <SoundMapSettings />
      </LanguageContext.Provider>
    </VSCodeProvider>
  ),
  root,
)
await settle()
assert(
  outbound.some((message) => (message as { type?: string }).type === "requestNotificationSettings"),
  "requests notification settings",
)
post({
  type: "notificationSettingsLoaded",
  settings: {
    attentionEnabled: true,
    attentionNotifications: false,
    attentionOSNotifications: false,
    attentionSound: "default",
    attentionSoundDirectory: "/sounds",
    attentionSoundMap: {
      intro: "voice_pack/intro/I01_double_beep_high.wav",
      done: "voice_pack/voice/01_task_complete.wav",
      subagent_done: "voice_pack/voice/01_task_complete.wav",
      testSuccess: "/custom/pass.wav",
      buildSuccess: "old.wav",
    },
    attentionSoundFiles: ["a.wav", "b.wav"],
    attentionSoundPack: {
      done: ["voice_pack/voice/01_task_complete.wav"],
      intro: ["voice_pack/intro/I01_double_beep_high.wav"],
    },
    attentionSoundSources: ["agent", "tasks", "terminal"],
    osNotificationsAvailable: true,
  },
})
await settle()

const warnings = [...root.querySelectorAll('[data-slot="sound-missing"]')]
assert.equal(warnings.length, 1, "only the missing file shows a warning")
assert.equal(warnings[0]?.getAttribute("title"), "file missing", "the warning names the problem")

const triggers = [...root.querySelectorAll<HTMLElement>('[data-slot="select-select-trigger"]')]
const labels = triggers.map((node) =>
  node.querySelector('[data-slot="select-select-trigger-value"]')?.textContent?.trim(),
)

assert.equal(triggers.length, 20, "renders one select per trigger")
assert(
  labels.every((label) => label && label.length > 0),
  `empty trigger labels: ${JSON.stringify(labels)}`,
)
assert(labels.includes("Default sound"), "session triggers show the fallback label")
assert(labels.includes("None"), "command triggers show the none label")
assert(root.textContent?.includes("Subagent done"), "subagent trigger is rendered")
assert(root.textContent?.includes("Subagent error"), "subagent error trigger is rendered")
assert(root.textContent?.includes("Pull request created"), "PR trigger is rendered")
assert(labels.includes("01_task_complete.wav"), "bundled voice file is selected")
assert(labels.includes("/custom/pass.wav"), "off-list absolute path is shown")
assert(labels.includes("I01_double_beep_high.wav"), "bundled intro is shown")
assert(labels.includes("old.wav (file missing)"), "missing relative file is marked before clear")

const tests = [...root.querySelectorAll<HTMLElement>('[data-slot="sound-test"]')]
assert.equal(tests.length, 20, "renders one test button per trigger")
tests[0]!.click()
const sent = outbound.filter(
  (message): message is { type: string; trigger?: string } =>
    typeof message === "object" && message !== null && "type" in message,
)
assert(
  sent.some((message) => message.type === "testSoundTrigger" && message.trigger === "intro"),
  "intro test sends its trigger",
)

const clear = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
  (button) => button.textContent?.trim() === "Clear",
)
assert(clear, "renders the clear button")
clear.click()
await settle()

const afterClearTriggers = [...root.querySelectorAll<HTMLElement>('[data-slot="select-select-trigger"]')]
const afterClearLabels = afterClearTriggers.map((node) =>
  node.querySelector('[data-slot="select-select-trigger-value"]')?.textContent?.trim(),
)

const updates = outbound.filter(
  (message): message is { type: "updateSetting"; key: string; value: unknown } =>
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "updateSetting" &&
    "key" in message &&
    "value" in message,
)
const directoryUpdate = updates.filter((message) => message.key === "attention.soundDirectory").at(-1)

dispose()

assert(!updates.some((message) => message.key === "attention.soundMap"), "clear preserves the sound map")
assert.equal(directoryUpdate?.value, null, "clear resets the sound directory")
assert(afterClearLabels.includes("old.wav (file missing)"), "missing relative file remains marked after clear")
