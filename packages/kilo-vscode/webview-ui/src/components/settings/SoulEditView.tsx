// fork_change - new file
import { Show, createEffect, createMemo, createSignal, on } from "solid-js"
import type { Component } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Card, CardDescription } from "@kilocode/kilo-ui/card"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Select } from "@kilocode/kilo-ui/select"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import SOUL from "../../../../../opencode/src/kilocode/soul.txt"
import { useConfig } from "../../context/config"
import { useLanguage } from "../../context/language"
import SettingsRow from "./SettingsRow"

const BUILTIN = SOUL.trim()
// Option keys of the dropdown. The prefix keeps a preset named "custom" apart from the custom option.
const DEFAULT = "builtin"
const CUSTOM = "custom"
const PREFIX = "preset:"

const SoulEditView: Component<{ onBack: () => void }> = (props) => {
  const { globalConfig, updateGlobalConfig, discarded } = useConfig()
  const language = useLanguage()
  const dialog = useDialog()
  const [name, setName] = createSignal("")
  // A discard brings back another text, so a leftover name would offer to replace the wrong preset.
  createEffect(on(discarded, () => setName(""), { defer: true }))

  const title = () => language.t("settings.agentBehaviour.soul.title")
  const text = () => globalConfig().soul ?? BUILTIN
  const presets = createMemo(() =>
    Object.entries(globalConfig().soul_presets ?? {}).flatMap(([name, body]) =>
      typeof body === "string" ? [{ name, body }] : [],
    ),
  )
  // The backend uses the built-in text when this one is blank.
  const builtin = () => !text().trim() || text() === BUILTIN
  const preset = createMemo(() => (builtin() ? undefined : presets().find((item) => item.body === text())))
  const active = () => {
    if (builtin()) return DEFAULT
    const item = preset()
    return item ? PREFIX + item.name : CUSTOM
  }
  const options = () => [
    DEFAULT,
    ...presets().map((item) => PREFIX + item.name),
    // Always a real option: without a value the dropdown would keep showing the last choice.
    ...(active() === CUSTOM ? [CUSTOM] : []),
  ]
  const label = (key: string) => {
    if (key === DEFAULT) return language.t("settings.agentBehaviour.soul.preset.builtin")
    if (key === CUSTOM) return language.t("settings.agentBehaviour.soul.preset.custom")
    return key.slice(PREFIX.length)
  }
  const target = () => name().trim()
  const taken = () => presets().some((item) => item.name === target())
  const ready = () => active() === CUSTOM && !!target()

  // Exact comparison: a trimmed one would swallow a new line typed at the end of the built-in text.
  const update = (value: string) => updateGlobalConfig({ soul: value === BUILTIN ? undefined : value })

  const edit = (value: string) => {
    // Offer to save an edited preset under its own name.
    const item = preset()
    if (item && !target()) setName(item.name)
    update(value)
  }

  const apply = (value: string) => {
    setName("")
    update(value)
  }

  const replace = (value: string) => {
    if (active() !== CUSTOM) {
      apply(value)
      return
    }
    dialog.show(() => (
      <Dialog title={language.t("settings.agentBehaviour.soul.replace.title")} fit>
        <div class="dialog-confirm-body">
          <span>{language.t("settings.agentBehaviour.soul.replace.confirm")}</span>
          <div class="dialog-confirm-actions">
            <Button variant="ghost" size="large" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="large"
              onClick={() => {
                dialog.close()
                apply(value)
              }}
            >
              {language.t("settings.agentBehaviour.soul.replace.button")}
            </Button>
          </div>
        </div>
      </Dialog>
    ))
  }

  const select = (key: string | undefined) => {
    if (!key || key === active()) return
    if (key === DEFAULT) {
      replace(BUILTIN)
      return
    }
    const item = presets().find((item) => PREFIX + item.name === key)
    if (item) replace(item.body)
  }

  const save = () => {
    if (!ready()) return
    updateGlobalConfig({ soul_presets: { [target()]: text() } })
    setName("")
  }

  return (
    <div>
      <div
        style={{
          display: "flex",
          "align-items": "center",
          "justify-content": "space-between",
          "margin-bottom": "16px",
        }}
      >
        <div style={{ display: "flex", "align-items": "center" }}>
          <IconButton
            size="small"
            variant="ghost"
            icon="arrow-left"
            aria-label={language.t("settings.agentBehaviour.editMode.back")}
            onClick={props.onBack}
          />
          <span style={{ "font-weight": "600", "font-size": "var(--kilo-font-size-14)", "margin-left": "8px" }}>
            {title()}
          </span>
        </div>
        <Button
          variant="ghost"
          size="small"
          disabled={globalConfig().soul === undefined}
          onClick={() => replace(BUILTIN)}
        >
          {language.t("settings.agentBehaviour.soul.reset")}
        </Button>
      </div>
      <Card variant="warning" style={{ "margin-bottom": "12px" }}>
        <CardDescription>{language.t("settings.agentBehaviour.soul.warning")}</CardDescription>
      </Card>
      <Card>
        <SettingsRow title={language.t("settings.agentBehaviour.soul.preset")}>
          <div class="command-rule-row" style={{ display: "flex", gap: "8px", "align-items": "center" }}>
            <Show when={preset()}>
              {(item) => (
                <IconButton
                  icon="close"
                  size="small"
                  variant="ghost"
                  aria-label={language.t("settings.agentBehaviour.soul.preset.delete")}
                  title={language.t("settings.agentBehaviour.soul.preset.delete")}
                  onClick={() => updateGlobalConfig({ soul_presets: { [item().name]: undefined } })}
                />
              )}
            </Show>
            <Select
              options={options()}
              current={active()}
              label={label}
              onSelect={select}
              variant="secondary"
              size="small"
              triggerVariant="settings"
              triggerProps={{ "aria-label": language.t("settings.agentBehaviour.soul.preset") }}
            />
          </div>
        </SettingsRow>
        <div
          style={{
            display: "flex",
            gap: "8px",
            "align-items": "center",
            "margin-bottom": "8px",
            "padding-bottom": "8px",
            "border-bottom": "1px solid var(--border-weak-base)",
          }}
        >
          <div style={{ flex: 1 }}>
            <TextField
              value={name()}
              label={language.t("settings.agentBehaviour.soul.preset.name")}
              hideLabel
              placeholder={language.t("settings.agentBehaviour.soul.preset.name")}
              onChange={(value) => setName(value)}
              onKeyDown={(e: KeyboardEvent) => {
                if (e.key === "Enter") save()
              }}
            />
          </div>
          <Button variant="secondary" disabled={!ready()} onClick={save}>
            {language.t(
              taken() ? "settings.agentBehaviour.soul.preset.replace" : "settings.agentBehaviour.soul.preset.save",
            )}
          </Button>
        </div>
        <div data-slot="settings-row-label-subtitle" style={{ "margin-bottom": "8px" }}>
          {language.t("settings.agentBehaviour.soul.hint")}
        </div>
        <TextField value={text()} label={title()} hideLabel multiline onChange={edit} />
      </Card>
    </div>
  )
}

export default SoulEditView
