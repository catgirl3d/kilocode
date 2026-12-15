import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type Component } from "solid-js" // fork_change
import { UserMessageDisplay } from "@kilocode/kilo-ui/message-part"
import { Icon } from "@kilocode/kilo-ui/icon" // fork_change
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { partFeedback } from "../../../../src/shared/browser-feedback"
import { injectedView } from "../../../../src/shared/injected-prompt"
import { imageMime } from "../../../../src/shared/image-data-url"
import type { Message, Part, TextPart } from "../../types/messages"
import { collapseMode, FOLD_LINES, PREVIEW_LINES } from "../../utils/message-collapse" // fork_change
import { BrowserReferences } from "./BrowserReferences"
import { ReviewComments } from "./ReviewComments"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"

interface VscodeUserMessageProps {
  message: Message
  parts: Part[]
  interrupted?: boolean
  queued?: boolean
  onEdit?: () => void
  queuedDisabled?: boolean
  editDisabled?: boolean
  onDelete?: () => void
  onFork?: () => void
  onRevert?: () => void
  revertDisabled?: boolean
  onSource?: (id: string) => boolean // fork_change
  searchActive?: boolean // fork_change - expand a collapsed match while searching
}

const ATTRIBUTION = /\n\n<!-- kilo-agent-manager source=([^ ]+) -->$/
// fork_change start - keep an expanded message open when the row remounts
const expandedMessages = new Set<string>()
// fork_change end

export const VscodeUserMessage: Component<VscodeUserMessageProps> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  // Cron and wakeup fires are synthetic parts flagged `metadata.wakeup`; show them as scheduled notes.
  const text = createMemo(() =>
    props.parts.find(
      (part): part is TextPart =>
        part.type === "text" &&
        (!part.synthetic || (part.metadata as { wakeup?: unknown } | undefined)?.wakeup === true),
    ),
  )
  const attribution = createMemo(() => text()?.text.match(ATTRIBUTION)?.[1])
  const feedback = createMemo(() => {
    const part = text()
    if (!part) return undefined
    return partFeedback(part.metadata, part.text)
  })
  const full = createMemo(() => (feedback()?.body ?? text()?.text)?.replace(ATTRIBUTION, ""))
  const view = createMemo(() => {
    const value = full()
    if (value == null) return undefined
    if (attribution()) return { label: "Sent by Kilo from another session" }
    return injectedView(text()?.metadata, value)
  })
  const [open, setOpen] = createSignal(false)
  const collapsed = createMemo(() => !!view()?.preview && !open())
  const body = createMemo(() => (collapsed() ? view()?.preview : full()))
  // fork_change start - collapse long user messages
  const key = `${props.message.sessionID}:${props.message.id}`
  // Injected prompts already collapse to their own preview with a toggle in
  // the attribution header; the measured clamp must not compete with it.
  const managed = createMemo(() => !view()?.preview)
  const [expanded, setExpanded] = createSignal(expandedMessages.has(key))
  const [long, setLong] = createSignal(expanded())
  const mode = () => (managed() && long() ? (expanded() ? "expanded" : "collapsed") : "short")
  let root: HTMLDivElement | undefined
  let frame: number | undefined
  let active = true

  const measure = () => {
    frame = undefined
    if (!managed()) return
    const el = root?.querySelector<HTMLElement>('[data-slot="user-message-content"]')
    if (!el || !el.isConnected) return
    const style = getComputedStyle(el)
    const line = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5
    if (!Number.isFinite(line) || line <= 0) return
    const next = collapseMode({
      content: el.scrollHeight,
      lineHeight: line,
      expanded: expanded(),
      managed: managed(),
    })
    if (next !== "short") {
      setLong(true)
      return
    }
    if (expanded()) {
      expandedMessages.delete(key)
      setExpanded(false)
    }
    setLong(false)
  }

  const schedule = () => {
    if (!active || frame !== undefined) return
    frame = requestAnimationFrame(measure)
  }

  const toggle = () => {
    const next = !expanded()
    setExpanded(next)
    if (next) expandedMessages.add(key)
    else expandedMessages.delete(key)
    schedule()
  }

  const toggleable = createMemo(() => mode() !== "short")
  const footer = createMemo(() => {
    if (!toggleable()) return undefined
    const label = () => language.t(expanded() ? "chat.userMessage.showLess" : "chat.userMessage.showFull")
    return (
      <div data-slot="user-message-collapse">
        <Tooltip value={label()} placement="left">
          <button
            type="button"
            data-slot="user-message-collapse-toggle"
            aria-label={label()}
            aria-expanded={expanded()}
            onClick={toggle}
          >
            <span data-slot="user-message-collapse-pill">
              <Icon name="chevron-down" size="small" />
            </span>
          </button>
        </Tooltip>
      </div>
    )
  })

  onMount(() => {
    const observer = new ResizeObserver(schedule)
    if (root) observer.observe(root)
    schedule()
    void document.fonts?.ready.then(schedule)
    onCleanup(() => {
      active = false
      observer.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
    })
  })

  createEffect(on(body, schedule))

  // Search already indexes the full text, so a match below the clamp would
  // scroll into view while staying hidden. Reveal the active match by expanding
  // the message; the user can still collapse it again afterwards.
  createEffect(() => {
    if (!props.searchActive || !managed() || !long()) return
    setExpanded(true)
    expandedMessages.add(key)
  })
  // fork_change end
  // fork_change start
  // A surface that already shows the sender focuses it; otherwise the extension
  // opens the sender wherever it lives: Agent Manager or the sidebar.
  const openSource = () => {
    const id = attribution()
    if (!id || props.onSource?.(id)) return
    vscode.postMessage({ type: "openSourceSession", sessionID: id })
  }
  // fork_change end

  // Build the header nodes once. UserMessageDisplay reads these props in
  // several Show conditions, and a JSX getter would rebuild a detached subtree
  // (with mounted Tooltip effects) on every read.
  const bubble = createMemo(() => {
    if (!view()) return undefined
    return (
      <div class="agent-manager-attribution" data-collapsed={collapsed() ? "" : undefined} dir="ltr">
        <span class="agent-manager-attribution-label">{view()?.label}</span>
        <Show when={attribution()}>
          <Tooltip value="Go to originating session" placement="top">
            <IconButton
              icon="square-arrow-top-right"
              size="small"
              variant="ghost"
              class="agent-manager-attribution-link"
              aria-label="Go to originating session"
              onClick={openSource}
            />
          </Tooltip>
        </Show>
        <Show when={view()?.preview}>
          <button
            type="button"
            class="agent-manager-attribution-toggle"
            aria-expanded={open()}
            onClick={() => setOpen((value) => !value)}
          >
            {open() ? "Hide prompt" : "Show prompt"}
          </button>
        </Show>
      </div>
    )
  })
  const header = createMemo(() => {
    if (!feedback()) return undefined
    return (
      <>
        <Show when={feedback()?.review}>
          {(review) => (
            <ReviewComments comments={review().comments} sessionID={props.message.sessionID} variant="message" />
          )}
        </Show>
        <Show when={feedback()?.browserFeedback}>
          {(browser) => <BrowserReferences references={browser().references} variant="message" />}
        </Show>
      </>
    )
  })

  // fork_change start - collapse long user messages
  return (
    <div
      ref={(el) => {
        root = el
      }}
      data-slot="user-message-collapsible"
      data-collapsed={mode() === "collapsed" ? "" : undefined}
      data-expanded={mode() === "expanded" ? "" : undefined}
      data-injected={managed() ? undefined : ""}
      style={{ "--kilo-user-message-preview": `${PREVIEW_LINES}lh`, "--kilo-user-message-fold": `${FOLD_LINES}lh` }}
    >
      <UserMessageDisplay
        message={props.message as unknown as Parameters<typeof UserMessageDisplay>[0]["message"]}
        parts={props.parts as unknown as Parameters<typeof UserMessageDisplay>[0]["parts"]}
        text={body()}
        copyText={view() ? full() : feedback() ? text()?.text : undefined}
        bubbleHeader={bubble()}
        bubbleFooter={footer()}
        header={header()}
        interrupted={props.interrupted}
        queued={props.queued}
        edit={
          props.onEdit
            ? { label: language.t("common.edit"), onClick: props.onEdit, disabled: props.editDisabled }
            : undefined
        }
        queuedDisabled={props.queuedDisabled}
        onDelete={props.onDelete}
        onFork={props.onFork}
        onRevert={props.onRevert}
        revertDisabled={props.revertDisabled}
        onImageClick={(dataUrl, filename) => {
          // Only claim the click when the host can decode the image; anything
          // else (remote URLs, non-base64 data URLs) keeps the modal fallback
          // rather than opening nothing at all.
          if (!imageMime(dataUrl)) return false
          vscode.postMessage({ type: "previewImage", dataUrl, filename: filename || "image" })
          return true
        }}
      />
    </div>
  )
  // fork_change end
}
