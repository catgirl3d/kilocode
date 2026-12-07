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
  InputEvent: window.InputEvent,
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
const { SoundMapSilent } = await import("../../src/shared/sound-map")
const SoundMap = await import("../../webview-ui/src/components/settings/SoundMapSettings")
const SoundMapSettings = SoundMap.default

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
      intro: "a.wav",
      done: "voice_pack/voice/01_task_complete.wav",
      subagent_done: "voice_pack/voice/01_task_complete.wav",
      question: SoundMapSilent,
      testSuccess: "/custom/pass.wav",
      buildSuccess: "old.wav",
    },
    attentionSoundFiles: ["a.wav", "b.wav"],
    attentionSoundPack: {
      done: ["voice_pack/voice/01_task_complete.wav"],
      intro: ["voice_pack/intro/I01_double_beep_high.wav"],
    },
    attentionSoundSources: ["agent", "tasks", "terminal"],
    attentionCommandRules: { "just test *": "test" },
    osNotificationsAvailable: true,
  },
})
await settle()

const warnings = [...root.querySelectorAll('[data-slot="sound-missing"]')]
assert.equal(warnings.length, 1, "only the missing file shows a warning")
assert.equal(warnings[0]?.getAttribute("title"), "file missing", "the warning names the problem")

const triggers = [...root.querySelectorAll<HTMLElement>('.sound-row [data-slot="select-select-trigger"]')]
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
assert.equal(labels[4], "None", "a session trigger set to none shows the none label")
assert(root.textContent?.includes("Subagent done"), "subagent trigger is rendered")
assert(root.textContent?.includes("Subagent error"), "subagent error trigger is rendered")
assert(root.textContent?.includes("Pull request created"), "PR trigger is rendered")
assert(labels.includes("01_task_complete.wav"), "bundled voice file is selected")
assert(labels.includes("/custom/pass.wav"), "off-list absolute path is shown")
assert(labels.includes("a.wav"), "a folder file is selected as intro")
assert(labels.includes("old.wav (file missing)"), "missing relative file is marked before clear")

const choiceLabels = { default: "Default sound", none: "None" }
const baseTriggers = ["done", "subagent_done", "subagent_error", "question", "permission", "error"] as const
for (const trigger of baseTriggers) {
  const choices = SoundMap.soundChoices(trigger, choiceLabels)
  assert.deepEqual(
    choices.map((option) => option.label),
    ["Default sound", "None"],
    `${trigger} offers Default and None`,
  )
  assert.equal(choices[1]?.value, SoundMapSilent, `${trigger} None stores the silent marker`)
  assert.deepEqual(
    SoundMap.selectSound({ [trigger]: "a.wav" }, trigger, choices[1]!.value),
    { [trigger]: SoundMapSilent },
    `${trigger} choosing None stores the silent marker`,
  )
  assert.deepEqual(
    SoundMap.selectSound({ [trigger]: SoundMapSilent }, trigger, choices[0]!.value),
    {},
    `${trigger} choosing Default removes the marker`,
  )
  assert.equal(SoundMap.soundPreview(choices[0]!.value), false, `${trigger} Default has no preview`)
  assert.equal(SoundMap.soundPreview(choices[1]!.value), false, `${trigger} None has no preview`)
}
assert.deepEqual(
  SoundMap.soundChoices("buildSuccess", choiceLabels).map((option) => option.label),
  ["None"],
  "a command trigger keeps only None",
)
assert.equal(SoundMap.soundPreview("a.wav"), true, "files keep their preview")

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

const ruleRows = [...root.querySelectorAll<HTMLElement>('[data-slot="command-rule"]')]
assert.equal(ruleRows.length, 1, "renders one user command rule")
assert(ruleRows[0]?.textContent?.includes("just test *"), "the user command rule shows its pattern")
const ruleAction = ruleRows[0]?.querySelector('[data-slot="select-select-trigger-value"]')?.textContent?.trim()
assert.equal(ruleAction, "test", "the user command rule shows its action")

const ruleUpdate = () =>
  outbound
    .filter(
      (message): message is { type: "updateSetting"; key: string; value: unknown } =>
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        (message as { type?: string }).type === "updateSetting" &&
        (message as { key?: string }).key === "attention.commandRules" &&
        "value" in message,
    )
    .at(-1)?.value

const ruleInput = root.querySelector<HTMLInputElement>('input[placeholder="just test *"]')
assert.ok(ruleInput, "renders the command rule pattern input")
ruleInput.value = "npm run lint *"
ruleInput.dispatchEvent(new InputEvent("input", { bubbles: true, data: "npm run lint *", inputType: "insertText" }))
await settle()

const addRule = root.querySelector<HTMLButtonElement>('[data-slot="command-rule-add"]')
assert.ok(addRule, "renders the command rule add button")
addRule.click()
await settle()
assert.deepEqual(
  ruleUpdate(),
  { "just test *": "test", "npm run lint *": "build" },
  "adding a command rule stores the default action",
)

const userRow = [...root.querySelectorAll<HTMLElement>('[data-slot="command-rule"]')].find((node) =>
  node.textContent?.includes("just test *"),
)
const removeUser = userRow?.querySelector<HTMLButtonElement>('[data-slot="command-rule-remove"]')
assert.ok(removeUser, "the user rule has a remove button")
removeUser.click()
await settle()
assert.deepEqual(ruleUpdate(), { "npm run lint *": "build" }, "removing a command rule keeps the rest")

const lastRow = [...root.querySelectorAll<HTMLElement>('[data-slot="command-rule"]')][0]
const removeLast = lastRow?.querySelector<HTMLButtonElement>('[data-slot="command-rule-remove"]')
assert.ok(removeLast, "the remaining rule has a remove button")
removeLast.click()
await settle()
assert.equal(ruleUpdate(), null, "removing the last command rule clears the setting")
assert.equal(root.querySelectorAll('[data-slot="command-rule"]').length, 0, "the last command rule row is gone")

const clear = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
  (button) => button.textContent?.trim() === "Clear",
)
assert(clear, "renders the clear button")
clear.click()
await settle()

const afterClearTriggers = [...root.querySelectorAll<HTMLElement>('.sound-row [data-slot="select-select-trigger"]')]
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
