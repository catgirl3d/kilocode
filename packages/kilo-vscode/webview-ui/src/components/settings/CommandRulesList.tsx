// fork_change - new file
import { Component, For, createSignal } from "solid-js"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Select } from "@kilocode/kilo-ui/select"
import { useLanguage } from "../../context/language"
import SettingsRow from "./SettingsRow"

const ACTIONS = ["build", "test", "typecheck", "deploy", "commit", "pr", "setup", "none"] as const

type Option = { value: string; label: string }

const OPTIONS: Option[] = ACTIONS.map((value) => ({ value, label: value }))

/** Sits in the same column as the sound rows' file select, so every select lines up. */
const ActionSelect: Component<{ value: string; onSelect: (value: string) => void }> = (props) => (
  <Select
    options={OPTIONS}
    current={OPTIONS.find((option) => option.value === props.value)}
    value={(option) => option.value}
    label={(option) => option.label}
    onSelect={(option) => {
      if (option && option.value !== props.value) props.onSelect(option.value)
    }}
    variant="secondary"
    size="small"
    triggerVariant="settings"
  />
)

const CommandRulesList: Component<{
  rules: Record<string, string>
  description: string
  placeholder: string
  onChange: (rules: Record<string, string>) => void
}> = (props) => {
  const language = useLanguage()
  const [draft, setDraft] = createSignal("")
  const [action, setAction] = createSignal("build")

  const add = () => {
    const pattern = draft().trim()
    if (!pattern) return
    props.onChange({ ...props.rules, [pattern]: action() })
    setDraft("")
  }

  const remove = (pattern: string) => {
    const next = { ...props.rules }
    delete next[pattern]
    props.onChange(next)
  }

  return (
    <>
      <div
        style={{
          "font-size": "var(--kilo-font-size-12)",
          color: "var(--text-weak-base, var(--vscode-descriptionForeground))",
          "margin-bottom": "8px",
        }}
      >
        {props.description}
      </div>
      <div
        data-slot="settings-row"
        style={{
          "margin-bottom": "8px",
          "padding-bottom": "8px",
          "border-bottom": "1px solid var(--border-weak-base)",
          "align-items": "center",
        }}
      >
        <div data-slot="settings-row-label">
          <TextField
            value={draft()}
            placeholder={props.placeholder}
            onChange={(value) => setDraft(value)}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === "Enter") add()
            }}
          />
        </div>
        <div data-slot="settings-row-input">
          <div class="command-rule-row" style={{ display: "flex", gap: "8px", "align-items": "center" }}>
            <IconButton
              icon="plus"
              size="small"
              variant="ghost"
              aria-label={language.t("common.add")}
              data-slot="command-rule-add"
              onClick={add}
            />
            <ActionSelect value={action()} onSelect={(value) => setAction(value)} />
          </div>
        </div>
      </div>
      <For each={Object.entries(props.rules)}>
        {([pattern, current]) => (
          <div data-slot="command-rule">
            <SettingsRow title={pattern}>
              <div class="command-rule-row" style={{ display: "flex", gap: "8px", "align-items": "center" }}>
                <IconButton
                  icon="close"
                  size="small"
                  variant="ghost"
                  aria-label={language.t("common.delete")}
                  data-slot="command-rule-remove"
                  onClick={() => remove(pattern)}
                />
                <ActionSelect
                  value={current}
                  onSelect={(next) => props.onChange({ ...props.rules, [pattern]: next })}
                />
              </div>
            </SettingsRow>
          </div>
        )}
      </For>
    </>
  )
}

export default CommandRulesList
