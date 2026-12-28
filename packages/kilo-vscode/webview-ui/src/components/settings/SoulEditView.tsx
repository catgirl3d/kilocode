// fork_change - new file
import type { Component } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Card } from "@kilocode/kilo-ui/card"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { TextField } from "@kilocode/kilo-ui/text-field"
import SOUL from "../../../../../opencode/src/kilocode/soul.txt"
import { useConfig } from "../../context/config"
import { useLanguage } from "../../context/language"

const BUILTIN = SOUL.trim()

const SoulEditView: Component<{ onBack: () => void }> = (props) => {
  const { globalConfig, updateGlobalConfig } = useConfig()
  const language = useLanguage()
  const title = () => language.t("settings.agentBehaviour.soul.title")
  // Exact comparison: a trimmed one would swallow a new line typed at the end of the built-in text.
  const update = (value: string) => updateGlobalConfig({ soul: value === BUILTIN ? undefined : value })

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
          onClick={() => updateGlobalConfig({ soul: undefined })}
        >
          {language.t("settings.agentBehaviour.soul.reset")}
        </Button>
      </div>
      <Card>
        <div data-slot="settings-row-label-subtitle" style={{ "margin-bottom": "8px" }}>
          {language.t("settings.agentBehaviour.soul.hint")}
        </div>
        <TextField value={globalConfig().soul ?? BUILTIN} label={title()} hideLabel multiline onChange={update} />
      </Card>
    </div>
  )
}

export default SoulEditView
