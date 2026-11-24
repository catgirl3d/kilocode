// fork_change - new file
import type { Accessor, Component } from "solid-js"
import { useConfig } from "../../context/config"
import { useLanguage } from "../../context/language"
import { useProvider } from "../../context/provider"
import { useSession } from "../../context/session"
import { parseModelString } from "../../../../src/shared/provider-model"
import { ModelSelectorBase } from "../shared/ModelSelector"

interface SubagentModelSelectorProps {
  sessionID?: Accessor<string | undefined>
  blocked?: boolean
}

/**
 * Subagent model for this chat only. It never writes config: the choice goes to
 * the CLI with the next prompt, so it cannot interrupt a running task.
 */
export const SubagentModelSelector: Component<SubagentModelSelectorProps> = (props) => {
  const cfg = useConfig()
  const language = useLanguage()
  const provider = useProvider()
  const session = useSession()
  const id = () => props.sessionID?.()
  const own = () => session.subagent(id()) ?? null
  const fallback = () => parseModelString(cfg.config().subagent_model ?? undefined)
  const current = () => own() ?? fallback()
  const hasOverrides = () =>
    session
      .allAgents()
      .some(
        (agent) =>
          (agent.mode === "subagent" || agent.mode === "all") && Boolean(cfg.config().agent?.[agent.name]?.model),
      )
  const experiment = () => cfg.config().experimental?.task_model_selection === true
  const title = () => language.t("settings.providers.subagentModel.title")
  const modelLabel = () => {
    const value = current()
    if (!value) return language.t("settings.providers.subagentModel.inherit")
    return provider.findModel(value)?.name ?? `${value.providerID}/${value.modelID}`
  }
  const source = () => {
    if (own()) return ""
    if (fallback()) return language.t("settings.providers.subagentModel.fromSettings")
    return language.t("settings.providers.subagentModel.inheritHint")
  }
  const hint = () =>
    [
      source(),
      hasOverrides() ? language.t("settings.providers.subagentModel.overrides") : "",
      experiment() ? language.t("settings.providers.subagentModel.agentChoice") : "",
    ]
      .filter(Boolean)
      .join(" ")
  const tooltip = () => {
    const note = hint()
    return `${title()}: ${modelLabel()}${note ? ` ${note}` : ""}`
  }

  function select(providerID: string, modelID: string) {
    session.setSubagent(id(), providerID && modelID ? { providerID, modelID } : null)
  }

  const focus = () =>
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("focusPrompt", { detail: { restore: true } })))

  return (
    <ModelSelectorBase
      value={current()}
      onSelect={select}
      trigger="subagent-model"
      allowClear
      clearLabel={language.t("settings.providers.subagentModel.useDefault")}
      label={title()}
      description={hint()}
      tooltip={tooltip()}
      icon="type-hierarchy-sub"
      triggerClass="subagent-model-selector-quick-open"
      compact
      blocked={props.blocked}
      onPick={focus}
      onCancel={focus}
    />
  )
}
