// fork_change - new file
import { Collapsible } from "@kilocode/kilo-ui/collapsible"
import { For, Show, type Component } from "solid-js"
import type { MemoryCaptureOutcome } from "../../types/messages/memory"
import { useLanguage } from "../../context/language"
import { captureBudgetText, captureItemText, captureSummary } from "../../utils/memory-capture"

export const MemoryCaptureLine: Component<{ capture: MemoryCaptureOutcome }> = (props) => {
  const language = useLanguage()
  const records = () => [...props.capture.items, ...props.capture.skipped]

  return (
    <Collapsible data-component="memory-capture-line" variant="ghost">
      <Collapsible.Trigger>
        <span data-slot="memory-capture-summary">{captureSummary(props.capture, language.t)}</span>
        <Collapsible.Arrow />
      </Collapsible.Trigger>
      <Collapsible.Content>
        <div data-slot="memory-capture-list">
          <For each={records()}>
            {(item) => <div data-slot="memory-capture-item">{captureItemText(item, language.t)}</div>}
          </For>
          <Show when={captureBudgetText(props.capture, language.t)}>
            {(text) => <div data-slot="memory-capture-budget">{text()}</div>}
          </Show>
        </div>
      </Collapsible.Content>
    </Collapsible>
  )
}
