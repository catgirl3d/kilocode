// fork_change - new file
import { For, Show, createSignal, type Component } from "solid-js"
import { Icon } from "@kilocode/kilo-ui/icon"
import { MemoryMarkerMeta } from "@kilocode/kilo-memory/marker-meta"
import type { MemoryCaptureOutcome } from "../../types/messages/memory"
import { useLanguage } from "../../context/language"
import { useMemory } from "../../context/memory"
import { captureBudgetText, captureSkipLabel, memorySummary } from "../../utils/memory-capture"

type Recall = MemoryMarkerMeta.Decoded
type CaptureItem = MemoryCaptureOutcome["items"][number]
type CaptureSkip = MemoryCaptureOutcome["skipped"][number]

export const MemoryRecall: Component<{ item: Recall }> = (props) => {
  const language = useLanguage()
  const mem = useMemory()
  const verbose = () => Boolean(mem.status()?.state.verbose)
  const values = () => MemoryMarkerMeta.snippets(props.item, verbose())
  const kind = (item: MemoryMarkerMeta.Item) =>
    `${language.t(`chat.memory.kind.${item.kind}`)}${item.key ? ` · ${item.key}` : ""}`

  return (
    <Show
      when={values().length > 0}
      fallback={
        <div>{`${language.t("chat.memory.badge.recalled")} · ${language.t("chat.memory.badge.items", { count: props.item.count.toLocaleString(language.locale()) })}`}</div>
      }
    >
      <For each={values()}>
        {(value) =>
          typeof value === "string" ? (
            <div>{value}</div>
          ) : (
            <div>
              <div data-slot="memory-recall-kind">{kind(value)}</div>
              <div data-slot="memory-recall-text">{value.text}</div>
            </div>
          )
        }
      </For>
    </Show>
  )
}

const MemoryRecordRow: Component<{ item: CaptureItem | CaptureSkip }> = (props) => {
  const language = useLanguage()
  const skipped = () => ("action" in props.item ? undefined : props.item)
  const action = () => (skipped() ? "skipped" : (props.item as CaptureItem).action)
  const label = () => {
    const skip = skipped()
    return skip ? captureSkipLabel(skip, language.t) : (props.item as CaptureItem).key
  }
  const text = () => (skipped()?.reason === "secret" ? undefined : props.item.text)

  return (
    <div data-slot="memory-record">
      <div data-slot="memory-record-head">
        <span data-slot="memory-record-action">{language.t(`chat.memory.capture.action.${action()}`)}</span>
        <span data-slot={skipped() ? "memory-record-reason" : "memory-record-key"}>{label()}</span>
        <Show when={!skipped()}>
          <span data-slot="memory-record-source">
            {(props.item as CaptureItem).file} › {(props.item as CaptureItem).section}
          </span>
        </Show>
      </div>
      <Show when={text()}>{(value) => <div data-slot="memory-record-text">{value()}</div>}</Show>
    </div>
  )
}

export const MemoryDetails: Component<{ capture?: MemoryCaptureOutcome; recall?: Recall }> = (props) => {
  const language = useLanguage()
  const records = () => [...(props.capture?.items ?? []), ...(props.capture?.skipped ?? [])]
  const budget = () => (props.capture ? captureBudgetText(props.capture, language.t) : undefined)

  return (
    <div data-component="memory-details">
      <Show when={props.recall}>{(item) => <MemoryRecall item={item()} />}</Show>
      <For each={records()}>{(item) => <MemoryRecordRow item={item} />}</For>
      <Show when={budget()}>{(text) => <div data-slot="memory-details-budget">{text()}</div>}</Show>
    </div>
  )
}

export const MemoryChip: Component<{
  capture?: MemoryCaptureOutcome
  recall?: Recall
  expanded: boolean
  onToggle: () => void
}> = (props) => {
  const language = useLanguage()
  const summary = () => memorySummary(props.capture, props.recall?.count, language.t)
  const records = () => [...(props.capture?.items ?? []), ...(props.capture?.skipped ?? [])]
  const budget = () => (props.capture ? captureBudgetText(props.capture, language.t) : undefined)
  const expandable = () => Boolean(props.recall || records().length > 0 || budget())

  return (
    <Show
      when={expandable()}
      fallback={
        <span data-slot="turn-memory">
          <span data-slot="turn-memory-text">{summary()}</span>
        </span>
      }
    >
      <button type="button" data-slot="turn-memory" aria-expanded={props.expanded} onClick={props.onToggle}>
        <span data-slot="turn-memory-text">{summary()}</span>
        <Icon name="chevron-right" size="small" />
      </button>
    </Show>
  )
}

export const MemoryLine: Component<{ capture: MemoryCaptureOutcome }> = (props) => {
  const [expanded, setExpanded] = createSignal(false)

  return (
    <div data-component="memory-line">
      <MemoryChip capture={props.capture} expanded={expanded()} onToggle={() => setExpanded((value) => !value)} />
      <Show when={expanded()}>
        <MemoryDetails capture={props.capture} />
      </Show>
    </div>
  )
}
