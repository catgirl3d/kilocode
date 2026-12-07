// fork_change - new file
import { Component, For, Show, createSignal, onCleanup } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Select } from "@kilocode/kilo-ui/select"
import { Switch } from "@kilocode/kilo-ui/switch"
import type { SoundSource, SoundTrigger } from "../../../../src/services/attention/audio-hooks"
import { SoundMapSilent } from "../../../../src/shared/sound-map" // fork_change
import type { ExtensionMessage } from "../../types/messages"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import SettingsRow from "./SettingsRow"
import CommandRulesList from "./CommandRulesList"

const TRIGGER_LABELS: Record<SoundTrigger, string> = {
  done: "settings.notifications.sounds.trigger.done",
  subagent_done: "settings.notifications.sounds.trigger.subagent_done",
  subagent_error: "settings.notifications.sounds.trigger.subagent_error",
  question: "settings.notifications.sounds.trigger.question",
  permission: "settings.notifications.sounds.trigger.permission",
  error: "settings.notifications.sounds.trigger.error",
  buildSuccess: "settings.notifications.sounds.trigger.buildSuccess",
  buildFailure: "settings.notifications.sounds.trigger.buildFailure",
  testSuccess: "settings.notifications.sounds.trigger.testSuccess",
  testFailure: "settings.notifications.sounds.trigger.testFailure",
  typecheckSuccess: "settings.notifications.sounds.trigger.typecheckSuccess",
  typecheckFailure: "settings.notifications.sounds.trigger.typecheckFailure",
  deployStart: "settings.notifications.sounds.trigger.deployStart",
  deployComplete: "settings.notifications.sounds.trigger.deployComplete",
  commit: "settings.notifications.sounds.trigger.commit",
  prCreated: "settings.notifications.sounds.trigger.prCreated",
  backgroundDone: "settings.notifications.sounds.trigger.backgroundDone",
  backgroundFailed: "settings.notifications.sounds.trigger.backgroundFailed",
  compaction: "settings.notifications.sounds.trigger.compaction",
  intro: "settings.notifications.sounds.trigger.intro",
}

const GROUPS: Array<{ title: string; triggers: SoundTrigger[] }> = [
  {
    title: "settings.notifications.sounds.group.global",
    triggers: ["intro"],
  },
  {
    title: "settings.notifications.sounds.group.session",
    triggers: ["done", "subagent_done", "subagent_error", "question", "permission", "error"],
  },
  {
    title: "settings.notifications.sounds.group.commands",
    triggers: [
      "buildSuccess",
      "buildFailure",
      "testSuccess",
      "testFailure",
      "typecheckSuccess",
      "typecheckFailure",
      "deployStart",
      "deployComplete",
      "commit",
      "prCreated",
    ],
  },
  {
    title: "settings.notifications.sounds.group.other",
    triggers: ["backgroundDone", "backgroundFailed", "compaction"],
  },
]

const SOURCES: Array<{ value: SoundSource; label: string }> = [
  { value: "agent", label: "settings.notifications.sounds.source.agent" },
  { value: "tasks", label: "settings.notifications.sounds.source.tasks" },
  { value: "terminal", label: "settings.notifications.sounds.source.terminal" },
]

const ORDER: SoundSource[] = ["agent", "tasks", "terminal"]
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/
// Kobalte treats the empty-string option key as no selection, which renders an
// empty trigger. A non-file sentinel keeps the trigger showing None/Default.
const NONE = "__kilo_none__"

function isBase(trigger: SoundTrigger) {
  return (
    trigger === "done" ||
    trigger === "subagent_done" ||
    trigger === "subagent_error" ||
    trigger === "question" ||
    trigger === "permission" ||
    trigger === "error"
  )
}

export function soundChoices(trigger: SoundTrigger, labels: { default: string; none: string }) {
  return isBase(trigger)
    ? [
        { value: NONE, label: labels.default, group: "" },
        { value: SoundMapSilent, label: labels.none, group: "" },
      ]
    : [{ value: NONE, label: labels.none, group: "" }]
}

export function selectSound(map: Record<string, string>, trigger: SoundTrigger, option: string) {
  const next = { ...map }
  const value = option === NONE ? "" : option
  if (value) next[trigger] = value
  else delete next[trigger]
  return next
}

export function soundPreview(value: string) {
  return value !== NONE && value !== SoundMapSilent
}

const SoundMapSettings: Component = () => {
  const vscode = useVSCode()
  const language = useLanguage()
  const [directory, setDirectory] = createSignal("")
  const [map, setMap] = createSignal<Record<string, string>>({})
  const [files, setFiles] = createSignal<string[]>([])
  const [pack, setPack] = createSignal<Record<string, string[]>>({})
  const [sources, setSources] = createSignal<SoundSource[]>(ORDER)
  const [rules, setRules] = createSignal<Record<string, string>>({})

  const unsubscribe = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "notificationSettingsLoaded") return
    setDirectory(message.settings.attentionSoundDirectory)
    setMap(message.settings.attentionSoundMap)
    setFiles(message.settings.attentionSoundFiles)
    setPack(message.settings.attentionSoundPack)
    setSources(ORDER.filter((source) => message.settings.attentionSoundSources.includes(source)))
    setRules(message.settings.attentionCommandRules ?? {})
  })

  onCleanup(unsubscribe)
  vscode.postMessage({ type: "requestNotificationSettings" })

  const missing = (trigger: SoundTrigger) => {
    const current = map()[trigger]
    if (!current || current === NONE || current === SoundMapSilent || ABSOLUTE.test(current)) return false
    // The host plays any bundled voice-pack file, also one listed under another trigger.
    if (Object.values(pack()).flat().includes(current)) return false
    return !files().includes(current)
  }

  const options = (trigger: SoundTrigger) => {
    const current = map()[trigger]
    const bundled = pack()[trigger] ?? []
    const custom = trigger === "intro" ? [] : files()
    const voice = language.t("settings.notifications.sounds.group.pack")
    const folder = language.t("settings.notifications.sounds.group.folder")
    const isMissing = missing(trigger)
    const list = [
      ...soundChoices(trigger, {
        default: language.t("settings.notifications.sounds.default"),
        none: language.t("settings.notifications.sounds.none"),
      }),
      ...bundled.map((file) => ({ value: file, label: file.split("/").pop() ?? file, group: voice })),
      ...custom.map((file) => ({ value: file, label: file.split("/").pop() ?? file, group: folder })),
    ]
    if (current && current !== NONE && !list.some((option) => option.value === current)) {
      list.push({
        value: current,
        label: isMissing ? `${current} (${language.t("settings.notifications.sounds.missing")})` : current,
        group: "",
      })
    }
    return list
  }

  const choose = (trigger: SoundTrigger, value: string) => {
    const next = selectSound(map(), trigger, value)
    setMap(next)
    vscode.postMessage({ type: "updateSetting", key: "attention.soundMap", value: next })
  }

  const toggle = (source: SoundSource, checked: boolean) => {
    const selected = checked ? [...sources(), source] : sources().filter((value) => value !== source)
    const next = ORDER.filter((value) => selected.includes(value))
    setSources(next)
    vscode.postMessage({ type: "updateSetting", key: "attention.soundSources", value: next })
  }

  const save = (next: Record<string, string>) => {
    setRules(next)
    vscode.postMessage({
      type: "updateSetting",
      key: "attention.commandRules",
      value: Object.keys(next).length ? next : null,
    })
  }

  return (
    <>
      <SettingsRow
        title={language.t("settings.notifications.sounds.folder")}
        description={language.t("settings.notifications.sounds.folder.description")}
      >
        <div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
          <span
            title={directory() || undefined}
            style={{
              "font-size": "var(--kilo-font-size-12)",
              color: "var(--vscode-descriptionForeground)",
              "max-width": "240px",
              overflow: "hidden",
              "text-overflow": "ellipsis",
              "white-space": "nowrap",
            }}
          >
            {directory() || language.t("settings.notifications.sounds.folder.empty")}
          </span>
          <Button variant="secondary" size="small" onClick={() => vscode.postMessage({ type: "pickSoundDirectory" })}>
            {language.t("settings.notifications.sounds.choose")}
          </Button>
          <Show when={directory()}>
            <Button
              variant="ghost"
              size="small"
              onClick={() => {
                setDirectory("")
                setFiles([])
                vscode.postMessage({ type: "updateSetting", key: "attention.soundDirectory", value: null })
              }}
            >
              {language.t("settings.notifications.sounds.clear")}
            </Button>
          </Show>
        </div>
      </SettingsRow>
      <SettingsRow
        title={language.t("settings.notifications.sounds.sources")}
        description={language.t("settings.notifications.sounds.sources.description")}
      >
        <div style={{ display: "flex", gap: "12px", "flex-wrap": "wrap" }}>
          <For each={SOURCES}>
            {(source) => (
              <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                <Switch
                  checked={sources().includes(source.value)}
                  onChange={(checked) => toggle(source.value, checked)}
                  hideLabel
                >
                  {language.t(source.label)}
                </Switch>
                <span>{language.t(source.label)}</span>
              </div>
            )}
          </For>
        </div>
      </SettingsRow>
      <div
        style={{
          "font-size": "var(--kilo-font-size-12)",
          "font-weight": "600",
          "text-transform": "uppercase",
          color: "var(--vscode-descriptionForeground)",
          margin: "16px 0 8px",
        }}
      >
        {language.t("settings.notifications.sounds.rules.title")}
      </div>
      <CommandRulesList
        rules={rules()}
        description={language.t("settings.notifications.sounds.rules.description")}
        placeholder={language.t("settings.notifications.sounds.rules.placeholder")}
        onChange={save}
      />
      <For each={GROUPS}>
        {(group) => (
          <>
            <div
              style={{
                "font-size": "var(--kilo-font-size-12)",
                "font-weight": "600",
                "text-transform": "uppercase",
                color: "var(--vscode-descriptionForeground)",
                margin: "16px 0 8px",
              }}
            >
              {language.t(group.title)}
            </div>
            <For each={group.triggers}>
              {(trigger) => (
                <SettingsRow title={language.t(TRIGGER_LABELS[trigger])}>
                  <div class="sound-row" style={{ display: "flex", gap: "8px", "align-items": "center" }}>
                    <Show when={missing(trigger)}>
                      <span
                        data-slot="sound-missing"
                        role="img"
                        title={language.t("settings.notifications.sounds.missing")}
                        aria-label={language.t("settings.notifications.sounds.missing")}
                      >
                        <Icon name="warning" size="small" />
                      </span>
                    </Show>
                    <IconButton
                      icon="play"
                      size="small"
                      variant="ghost"
                      aria-label={language.t("settings.notifications.testSound")}
                      data-slot="sound-test"
                      onClick={() => vscode.postMessage({ type: "testSoundTrigger", trigger })}
                    />
                    <Select
                      options={options(trigger)}
                      current={options(trigger).find((option) => option.value === (map()[trigger] || NONE))}
                      value={(option) => option.value}
                      label={(option) => option.label}
                      onSelect={(option) => {
                        if (option) choose(trigger, option.value)
                      }}
                      variant="secondary"
                      size="small"
                      triggerVariant="settings"
                      groupBy={(option) => option.group}
                      class="sound-map-select"
                    >
                      {(option) => (
                        <span style={{ display: "flex", "align-items": "center", gap: "6px" }}>
                          <Show when={option && soundPreview(option.value)}>
                            <IconButton
                              icon="play"
                              size="small"
                              variant="ghost"
                              tabIndex={-1}
                              aria-label={language.t("settings.notifications.sounds.play")}
                              data-slot="sound-preview"
                              onPointerDown={(event) => {
                                event.preventDefault()
                                event.stopPropagation()
                              }}
                              onPointerUp={(event) => event.stopPropagation()}
                              onClick={(event) => {
                                event.preventDefault()
                                event.stopPropagation()
                                if (option) vscode.postMessage({ type: "previewSoundFile", value: option.value })
                              }}
                            />
                          </Show>
                          <span>{option?.label}</span>
                        </span>
                      )}
                    </Select>
                  </div>
                </SettingsRow>
              )}
            </For>
          </>
        )}
      </For>
    </>
  )
}

export default SoundMapSettings
