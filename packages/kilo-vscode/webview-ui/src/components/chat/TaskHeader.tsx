// fork_change start - session maintenance actions moved into the overflow menu
/**
 * TaskHeader component
 * Sticky header above the chat messages showing session title,
 * cost, context usage, and session maintenance actions.
 * Todo progress lives in the session dock (see TodoChip).
 *
 * When expanded, shows the task timeline (colored bars representing
 * session activity) and a context window progress bar.
 */
// fork_change end

import { Component, For, Show, createMemo, createSignal, createEffect, on, onMount, onCleanup } from "solid-js"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { Icon } from "@kilocode/kilo-ui/icon" // fork_change
import { Switch } from "@kilocode/kilo-ui/switch" // fork_change
import { useSession } from "../../context/session"
// fork_change start
import { useMemory } from "../../context/memory"
import { useConfig } from "../../context/config"
// fork_change end
import { calcTokenUsage, collapseCostBreakdown, sessionCost } from "../../context/session-utils"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { TaskTimeline } from "./TaskTimeline"
import { ContextProgress } from "./ContextProgress"
import { TaskUsage } from "./TaskUsage"
import { TranscriptSearch } from "./TranscriptSearch"
import { useTranscriptSearch } from "../../context/transcript-search"
import { hasModelUsage, sessionModel, tokenSummary } from "../../context/model-usage"
import { useProvider } from "../../context/provider"
import { buildTriggerLabel, sanitizeName } from "../shared/model-selector-utils"
import { SessionRenameEditor } from "../shared/SessionRenameEditor"
import type { ExtensionMessage } from "../../types/messages"
// fork_change start
import { DeferredPopover } from "../shared/DeferredPopover"
import { SessionTags, SessionTagsButton } from "../shared/SessionTags"
import { isPendingTab } from "../../utils/local-tabs"
import type { MemoryActivity } from "../../utils/memory-activity"
import { PromptOverflow, type OverflowItem } from "./PromptOverflow"
import { useClipboard } from "@kilocode/kilo-ui/context/clipboard"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { Button } from "@kilocode/kilo-ui/button"
import { focusPrompt } from "../../utils/tab-navigation"
import { ClearReasoningDialog } from "./ClearReasoningDialog"
import { ClearToolsDialog } from "./ClearToolsDialog"
// fork_change end

interface TaskHeaderProps {
  readonly?: boolean
  onConvert?: (sessionId: string) => void // fork_change
  onFork?: (sessionId: string) => void // fork_change
}

export const TaskHeader: Component<TaskHeaderProps> = (props) => {
  const session = useSession()
  const memory = useMemory() // fork_change
  const language = useLanguage()
  const search = useTranscriptSearch()
  const { settings } = useConfig() // fork_change

  const title = createMemo(() => session.currentSession()?.title ?? language.t("command.session.new"))
  const canRename = createMemo(() => !props.readonly && !!session.currentSession())
  // fork_change start - tags and the session ID action belong only to an existing local session
  const sid = createMemo(() => {
    const id = session.currentSession()?.id
    if (!id || id.startsWith("cloud:") || isPendingTab(id)) return undefined
    return id
  })
  // fork_change end
  const hasMessages = createMemo(() => session.messages().length > 0)
  const busy = createMemo(() => session.status() === "busy")
  // fork_change start - compacting would finalize an active revert and erase its hidden history
  const canCompact = createMemo(
    () => !busy() && !session.revert() && session.visibleMessages().length > 0 && !!session.selected(),
  )
  // fork_change end
  // fork_change start - reasoning and tool-output clears are only offered for an idle local session
  const canReasoningClear = createMemo(() => {
    const id = sid()
    return (
      !props.readonly &&
      session.status() === "idle" &&
      !session.revert() &&
      hasMessages() &&
      !!id &&
      !session.reasoningClearing(id)
    )
  })
  const canToolClear = createMemo(() => {
    const id = sid()
    return (
      !props.readonly &&
      session.status() === "idle" &&
      !session.revert() &&
      hasMessages() &&
      !!id &&
      !session.toolClearing(id)
    )
  })
  // fork_change end
  const compact = createMemo(() => Boolean(settings()["chat.compactHeaderActions"] ?? true)) // fork_change

  // fork_change start - session actions fold into the "..." menu
  const clipboard = useClipboard()
  const dialog = useDialog()
  const copy = (id: string | undefined) => {
    if (!id) return
    void Promise.resolve(clipboard.write(id)).catch(() =>
      showToast({ variant: "error", title: language.t("session.action.copyId.failed") }),
    )
  }
  const copyId = () => copy(sid())
  const canFork = createMemo(() => session.status() === "idle" && !!sid())
  const fork = () => {
    const id = sid()
    if (id) props.onFork?.(id)
  }
  // The dialog keeps the session it was opened for, even if the current session changes meanwhile.
  // Nothing restores focus when the dialog unmounts, so it returns to the prompt once the focus trap lifts.
  const remove = () => {
    const id = sid()
    if (!id) return
    const name = session.currentSession()?.title || language.t("session.untitled")
    dialog.show(
      () => (
        <Dialog title={language.t("session.delete.title")} fit>
          <div class="dialog-confirm-body">
            <span>{language.t("session.delete.confirm", { name })}</span>
            <div class="dialog-confirm-actions">
              <Button variant="ghost" size="large" onClick={() => dialog.close()}>
                {language.t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                size="large"
                onClick={() => {
                  session.deleteSession(id)
                  dialog.close()
                }}
              >
                {language.t("session.delete.button")}
              </Button>
            </div>
          </div>
        </Dialog>
      ),
      () => requestAnimationFrame(focusPrompt),
    )
  }
  const openReasoningClear = () => {
    const id = sid()
    if (!id || !canReasoningClear()) return
    dialog.show(
      () => <ClearReasoningDialog sessionID={id} />,
      () => {
        // onClose runs synchronously; the dialog unmounts 100 ms later, after a pending delayed preview may fire.
        session.reasoningCancel(id)
        requestAnimationFrame(focusPrompt)
      },
    )
  }
  const openToolClear = () => {
    const id = sid()
    if (!id || !canToolClear()) return
    dialog.show(
      () => <ClearToolsDialog sessionID={id} />,
      () => {
        // onClose runs synchronously; the dialog unmounts 100 ms later, after a pending delayed preview may fire.
        session.toolCancel(id)
        requestAnimationFrame(focusPrompt)
      },
    )
  }
  const actions = createMemo<OverflowItem[]>(() => [
    {
      key: "search",
      icon: "magnifying-glass",
      label: language.t("chat.search.toggle"),
      run: () => toggleSearch(),
    },
    ...(props.onFork
      ? [
          {
            key: "fork",
            icon: "fork",
            label: language.t("agentManager.tab.forkSession"),
            disabled: !canFork(),
            run: fork,
          } satisfies OverflowItem,
        ]
      : []),
    {
      key: "compact",
      icon: "compress",
      label: language.t("command.session.compact"),
      description: session.revert() ? language.t("command.session.compact.blocked") : undefined,
      disabled: !canCompact(),
      run: () => session.compact(),
    },
    {
      key: "toolClear",
      icon: "collapse",
      label: language.t("command.session.toolClear"),
      disabled: !canToolClear(),
      run: openToolClear,
    },
    {
      key: "reasoningClear",
      icon: "brain",
      label: language.t("command.session.reasoningClear"),
      disabled: !canReasoningClear(),
      run: openReasoningClear,
    },
    {
      key: "copyId",
      icon: "copy",
      label: language.t("session.action.copyId"),
      disabled: !sid(),
      run: copyId,
    },
    {
      key: "disconnectCli",
      icon: "circle-x",
      label: language.t("chat.action.disconnectCli"),
      run: () => vscode.postMessage({ type: "disconnectCli" }),
    },
    {
      key: "delete",
      icon: "trash",
      label: language.t("session.delete.title"),
      disabled: !sid(),
      run: remove,
    } satisfies OverflowItem,
  ])
  // Convert needs an idle session. Only the session id is read here, so a sub-agent with no status entry counts as idle.
  // The sidebar viewer's host re-checks the status before forking; the Agent Manager inspector's host does not.
  const ready = createMemo(() => session.status() === "idle" && !!session.currentSessionID())
  const convert = () => {
    const id = session.currentSessionID()
    if (!id) return
    props.onConvert?.(id)
  }
  const menu = createMemo<OverflowItem[]>(() => [
    {
      key: "copyId",
      icon: "copy",
      label: language.t("session.action.copyId"),
      disabled: !session.currentSessionID(),
      run: () => copy(session.currentSessionID()),
    },
    {
      key: "convert",
      icon: "fork",
      label: language.t("session.action.convert"),
      description: language.t("session.action.convert.description"),
      disabled: !ready(),
      run: convert,
    },
  ])
  // fork_change end

  // fork_change start - the search toggle, inline in the classic layout and in read-only viewers
  const searchView = () => (
    <Tooltip value={language.t("chat.search.toggle")} placement="bottom">
      <IconButton
        icon="magnifying-glass"
        size="small"
        variant="ghost"
        class="task-header-search-toggle"
        data-active={search.active() ? "" : undefined}
        onClick={toggleSearch}
        aria-label={language.t("chat.search.toggle")}
        aria-pressed={search.active()}
      />
    </Tooltip>
  )
  // fork_change end

  const money = createMemo(() => new Intl.NumberFormat(language.locale(), { style: "currency", currency: "USD" }))
  const fmt = (n: number) => money().format(n)

  // fork_change start - the reported total includes /btw spend, so the breakdown lists it too
  const breakdown = () =>
    session.showsUsageCosts()
      ? session.btw.breakdown(session.currentSessionID(), session.costBreakdown(), language.t("prompt.btw.cost"))
      : session.costBreakdown()
  // fork_change end
  const total = createMemo(() =>
    sessionCost(breakdown(), session.currentSession(), session.showsUsageCosts() ? session.modelUsage() : undefined),
  )

  const cost = createMemo(() => {
    const value = total().total
    if (value === 0) return undefined
    return fmt(value)
  })

  const costTooltip = createMemo(() => {
    const items = breakdown()
    if (items.length <= 1 || total().partial) return <span>{language.t("context.usage.sessionCost")}</span>
    const collapsed = collapseCostBreakdown(items, (n) =>
      language.t("context.usage.olderSessions", { count: String(n) }),
    )
    return (
      <div style={{ "text-align": "left", "white-space": "nowrap" }}>
        <For each={collapsed}>{(e) => <div>{`${e.label}: ${fmt(e.cost)}`}</div>}</For>
      </div>
    )
  })

  const context = createMemo(() => {
    const usage = session.contextUsage()
    if (!usage) return undefined
    const tokens = usage.tokens.toLocaleString(language.locale())
    const pct = usage.percentage !== null ? `${usage.percentage}%` : undefined
    const label = usage.percentage !== null ? `${Math.min(100, usage.percentage)}%` : undefined // fork_change
    return { tokens, pct, label } // fork_change
  })

  const tokens = createMemo(() => {
    const usage = session.modelUsage()
    return hasModelUsage(usage, session.showsUsageCosts())
      ? tokenSummary(usage)
      : calcTokenUsage(session.visibleMessages())
  })

  // Subagents run with their own model and reasoning effort, so show them in the header.
  // Subagent viewers are read-only and may not have the child session info loaded.
  const provider = useProvider()
  const model = createMemo(() => {
    if (!props.readonly && !session.currentSession()?.parentID) return undefined
    const sel = sessionModel(session.messages())
    if (!sel) return undefined
    const info = provider.findModel(sel)
    const name = buildTriggerLabel(info && sanitizeName(info.name), sel.providerID, sel, false, "", true, {
      select: language.t("dialog.model.select.title"),
      noProviders: language.t("dialog.model.noProviders"),
      notSet: language.t("dialog.model.notSet"),
    })
    const variant = sel.variant ? sel.variant.charAt(0).toUpperCase() + sel.variant.slice(1) : undefined
    return { name, variant, id: `${sel.providerID}/${sel.modelID}` }
  })

  const hasTimeline = createMemo(() => {
    for (const m of session.visibleMessages()) {
      if (m.role !== "assistant") continue
      if (session.getParts(m.id).some((p) => p.type !== "step-start")) return true
    }
    return false
  })

  // fork_change start
  const memoryVerbose = createMemo(() => Boolean(memory.status()?.state.verbose))
  const memoryActive = createMemo(() => {
    if (!memory.enabled()) return false
    const stats = memory.status()?.state.stats
    return !!stats && stats.lastInjectedSessionID === session.currentSessionID() && stats.lastInjectedTokens > 0
  })
  const memoryStatus = createMemo(() => {
    if (memory.error()) return memory.error()!
    if (memory.loading()) return language.t("chat.memory.status.loading")
    if (!memory.enabled()) return language.t("chat.memory.project.disabled")
    if (memoryActive()) return language.t("chat.memory.status.active")
    return language.t("chat.memory.project.enabled")
  })
  const activity = createMemo(() => [...memory.activity()].sort((a, b) => b.at - a.at))
  const activityLines = createMemo(() => {
    if (memory.error() || !memory.enabled()) return []
    const loaded = activity().reduce((sum, item) => sum + (item.type === "loaded" ? item.tokens : 0), 0)
    const recalled = activity().reduce((sum, item) => sum + (item.type === "recalled" ? item.count : 0), 0)
    const saved = activity().reduce((sum, item) => sum + (item.type === "saved" ? item.count : 0), 0)
    return [
      ...(loaded > 0
        ? [language.t("chat.memory.activity.loaded", { tokens: loaded.toLocaleString(language.locale()) })]
        : []),
      ...(recalled > 0
        ? [language.t("chat.memory.activity.recalled", { count: recalled.toLocaleString(language.locale()) })]
        : []),
      ...(saved > 0
        ? [language.t("chat.memory.activity.saved", { count: saved.toLocaleString(language.locale()) })]
        : []),
    ]
  })
  const activityItems = createMemo(() =>
    activity()
      .flatMap((item) => {
        const values =
          item.type === "saved" ? [...item.refs, ...item.items] : item.items.length > 0 ? item.items : item.refs
        return values.flatMap((value) => {
          const text = value.trim()
          return text ? [{ type: item.type, value: text }] : []
        })
      })
      .slice(0, 5),
  )
  const activityLabel = (item: { type: MemoryActivity["type"]; value: string }) =>
    language.t(`chat.memory.activity.${item.type}.item`, { item: item.value })
  const activitySummaryView = () => (
    <div data-slot="task-header-memory-activity">
      <Show
        when={activityLines().length > 0}
        fallback={<div data-slot="task-header-memory-activity-summary">{language.t("chat.memory.activity.idle")}</div>}
      >
        <div data-slot="task-header-memory-activity-summary">
          <For each={activityLines()}>{(line) => <div>{line}</div>}</For>
        </div>
      </Show>
    </div>
  )
  const activityTooltip = () => (
    <>
      <div data-slot="task-header-context-tooltip-title">{language.t("settings.context.title")}</div>
      <div data-slot="task-header-context-tooltip-status">{memoryStatus()}</div>
      {activitySummaryView()}
      <Show when={memoryVerbose() && activityItems().length > 0}>
        <div data-slot="task-header-memory-activity-list">
          <For each={activityItems()}>{(item) => <div>{activityLabel(item)}</div>}</For>
        </div>
      </Show>
    </>
  )

  // fork_change end
  const vscode = useVSCode()
  const [expanded, setExpanded] = createSignal(true)

  // Read initial value from VS Code settings
  onMount(() => vscode.postMessage({ type: "requestTimelineSetting" }))
  const handler = (e: MessageEvent<ExtensionMessage>) => {
    if (e.data.type === "timelineSettingLoaded") setExpanded(e.data.visible)
  }
  window.addEventListener("message", handler)
  onCleanup(() => window.removeEventListener("message", handler))

  // "Kilo Code: Toggle Chat Search" (Command Palette) toggles the search
  // bar from here rather than TranscriptSearch.tsx itself: that component
  // only mounts once search.active() is already true (it's behind a
  // <Show>), so it can never be what turns search on in the first place —
  // and it also wouldn't exist anymore to react to a request to close it.
  // TaskHeader is mounted the whole time there's an active chat, so it's
  // the right place to react to the external toggle request.
  const toggleSearch = () => (search.active() ? search.closeSearch() : search.setActive(true))
  window.addEventListener("focusTranscriptSearch", toggleSearch)
  onCleanup(() => window.removeEventListener("focusTranscriptSearch", toggleSearch))

  // Whenever search closes via an explicit user action — the header toggle
  // button, the command palette toggle above, the search bar's own "X", or
  // Escape — send focus back to the chat input rather than leaving it
  // stranded on whatever control was just clicked/removed. Watches
  // `closeSignal` rather than `active()` transitions so that MessageList
  // silently resetting the widget on a session/tab change (which also
  // flips `active()` false) can't trigger this same aggressive restore and
  // steal focus back from the tab strip's own focus handling. `defer: true`
  // skips the initial run so mounting doesn't immediately steal focus.
  createEffect(
    on(
      () => search.closeSignal(),
      () => {
        window.dispatchEvent(new CustomEvent("focusPrompt", { detail: { restore: true } }))
      },
      { defer: true },
    ),
  )

  const toggle = () => {
    const next = !expanded()
    setExpanded(next)
    vscode.postMessage({ type: "updateSetting", key: "showTaskTimeline", value: next })
  }

  const [renaming, setRenaming] = createSignal<{ id: string; title: string }>()

  const startRename = () => {
    if (props.readonly) return
    const info = session.currentSession()
    if (!info) return
    setRenaming({ id: info.id, title: info.title ?? "" })
  }

  const commitRename = (title: string) => {
    const info = renaming()
    if (!info) return
    setRenaming(undefined)
    if (title === info.title) return
    session.renameSession(info.id, title)
  }

  const cancelRename = () => {
    setRenaming(undefined)
  }

  createEffect(() => {
    const info = renaming()
    if (info && session.currentSession()?.id !== info.id) setRenaming(undefined)
  })

  return (
    <Show when={hasMessages()}>
      <div data-component="task-header">
        <div data-slot="task-header-title">
          {/* fork_change start - shrinkable title region */}
          <div data-slot="task-header-name">
            <Show
              when={!renaming()}
              fallback={
                <SessionRenameEditor
                  title={renaming()?.title ?? ""}
                  autosize
                  onSave={commitRename}
                  onCancel={cancelRename}
                />
              }
            >
              <span
                data-slot="task-header-title-trigger"
                data-renamable={canRename() ? "" : undefined}
                title={canRename() ? language.t("agentManager.worktree.doubleClickRename") : title()}
                tabIndex={canRename() ? 0 : undefined}
                role={canRename() ? "button" : undefined}
                onDblClick={startRename}
                onKeyDown={(e) => {
                  if (!canRename() || (e.key !== "Enter" && e.key !== " ")) return
                  e.preventDefault()
                  startRename()
                }}
              >
                <span data-slot="task-header-title-label" dir="auto">
                  {title()}
                </span>
              </span>
            </Show>
          </div>
          {/* fork_change end */}
        </div>
        <Show when={model()}>
          {(m) => (
            <Tooltip
              class="task-header-model"
              value={
                <div style={{ "text-align": "left", "white-space": "nowrap" }}>
                  <div>{m().id}</div>
                  <Show when={m().variant}>
                    <div>{`${language.t("prompt.thinking.tooltip")}: ${m().variant}`}</div>
                  </Show>
                </div>
              }
              placement="bottom"
            >
              <span data-slot="task-header-model-name">{m().name}</span>
              <Show when={m().variant}>
                <span data-slot="task-header-model-variant">{m().variant}</span>
              </Show>
            </Tooltip>
          )}
        </Show>
        <div data-slot="task-header-stats">
          <Show when={cost()}>
            {(c) => (
              <Tooltip value={costTooltip()} placement="bottom">
                <span>{c()}</span>
              </Tooltip>
            )}
          </Show>
          <Show when={context()}>
            {(ctx) => (
              <Tooltip
                value={ctx().pct ? `${ctx().tokens} tokens (${ctx().pct} of context)` : `${ctx().tokens} tokens`}
                placement="bottom"
              >
                {/* fork_change start */}
                <span>{ctx().label ?? ctx().tokens}</span>
                {/* fork_change end */}
              </Tooltip>
            )}
          </Show>
          {/* fork_change start - session tags sit left of the context control */}
          <Show when={sid()}>
            {(id) => (
              <>
                <SessionTags sessionID={id()} compact />
                <Show when={!props.readonly}>
                  <SessionTagsButton sessionID={id()} />
                </Show>
              </>
            )}
          </Show>
          <Tooltip value={activityTooltip()} placement="bottom" contentClass="task-header-memory-tooltip">
            <DeferredPopover
              placement="bottom-end"
              portal={false}
              class="task-header-context-popover"
              triggerAs="button"
              triggerProps={{
                type: "button",
                class: "task-header-context-trigger",
                get ["aria-label"]() {
                  return language.t("settings.context.title")
                },
              }}
              trigger={
                <>
                  <Icon name="server" size="small" />
                  <Show when={memoryActive()}>
                    <span data-slot="task-header-memory-dot" />
                  </Show>
                </>
              }
            >
              <div data-slot="task-header-context-menu">
                <div data-slot="task-header-context-title">{language.t("settings.context.title")}</div>
                <section data-slot="task-header-context-section">
                  <div data-slot="task-header-context-section-title">
                    <Icon name="memory" size="small" />
                    <span>{language.t("settings.context.memory.title")}</span>
                  </div>
                  <div data-slot="task-header-memory-status">{memoryStatus()}</div>
                  {activitySummaryView()}
                  <div data-slot="task-header-context-actions">
                    <Show
                      when={memory.enabled()}
                      fallback={
                        <button
                          data-slot="task-header-context-action"
                          disabled={memory.pending()}
                          onClick={() => memory.enable()}
                        >
                          {language.t("chat.memory.enable")}
                        </button>
                      }
                    >
                      <button
                        data-slot="task-header-context-action"
                        disabled={memory.loading() || memory.pending()}
                        onClick={() => memory.showMemory()}
                      >
                        {language.t("chat.memory.inspect")}
                      </button>
                      <button
                        data-slot="task-header-context-action"
                        disabled={memory.pending()}
                        onClick={() => memory.remember()}
                      >
                        {language.t("chat.memory.remember")}
                      </button>
                      <button
                        data-slot="task-header-context-action"
                        disabled={memory.pending()}
                        onClick={() => memory.forget()}
                      >
                        {language.t("chat.memory.forget")}
                      </button>
                      <button
                        data-slot="task-header-context-action"
                        disabled={memory.pending()}
                        onClick={() => memory.rebuild()}
                      >
                        {language.t("chat.memory.rebuild")}
                      </button>
                      <button
                        data-slot="task-header-context-action"
                        disabled={memory.pending()}
                        onClick={() => memory.disable()}
                      >
                        {language.t("chat.memory.disable")}
                      </button>
                    </Show>
                  </div>
                  <Show when={memory.enabled()}>
                    <div data-slot="task-header-memory-verbose">
                      <span>{language.t("chat.memory.verbose")}</span>
                      <Switch
                        checked={memoryVerbose()}
                        disabled={memory.pending()}
                        hideLabel
                        onChange={(next) => memory.verbose(next ? "on" : "off")}
                      >
                        {language.t("chat.memory.verbose")}
                      </Switch>
                    </div>
                  </Show>
                </section>
              </div>
            </DeferredPopover>
          </Tooltip>
          {/* fork_change end */}
          {/* fork_change start - compact mode folds actions into the overflow menu; read-only viewers keep the inline search */}
          <Show when={compact()}>
            <Show when={props.readonly} fallback={<PromptOverflow items={actions()} placement="bottom-end" />}>
              {searchView()}
              <Show when={props.onConvert}>
                <PromptOverflow items={menu()} placement="bottom-end" />
              </Show>
            </Show>
          </Show>
          <Show when={!compact()}>
            <Show when={!props.readonly}>
              <Tooltip
                value={
                  session.revert()
                    ? language.t("command.session.compact.blocked")
                    : language.t("command.session.compact")
                }
                placement="bottom"
              >
                <IconButton
                  icon="compress"
                  size="small"
                  variant="ghost"
                  disabled={!canCompact()}
                  onClick={() => session.compact()}
                  aria-label={language.t("command.session.compact")}
                />
              </Tooltip>
              <Tooltip value={language.t("command.session.toolClear")} placement="bottom">
                <IconButton
                  icon="collapse"
                  size="small"
                  variant="ghost"
                  disabled={!canToolClear()}
                  onClick={openToolClear}
                  aria-label={language.t("command.session.toolClear")}
                />
              </Tooltip>
              <Tooltip value={language.t("command.session.reasoningClear")} placement="bottom">
                <IconButton
                  icon="brain"
                  size="small"
                  variant="ghost"
                  disabled={!canReasoningClear()}
                  onClick={openReasoningClear}
                  aria-label={language.t("command.session.reasoningClear")}
                />
              </Tooltip>
              <Show when={props.onFork}>
                <Tooltip value={language.t("agentManager.tab.forkSession")} placement="bottom">
                  <IconButton
                    icon="fork"
                    size="small"
                    variant="ghost"
                    disabled={!canFork()}
                    onClick={fork}
                    aria-label={language.t("agentManager.tab.forkSession")}
                  />
                </Tooltip>
              </Show>
            </Show>
            {searchView()}
            <Show when={props.readonly && props.onConvert}>
              <PromptOverflow items={menu()} placement="bottom-end" />
            </Show>
          </Show>
          {/* fork_change end */}
          <Show when={hasMessages()}>
            <IconButton
              icon="chevron-down"
              size="small"
              variant="ghost"
              data-slot="task-header-expand"
              onClick={toggle}
              aria-expanded={expanded()}
              aria-label="Toggle timeline"
            />
          </Show>
        </div>
      </div>
      {/* Standalone search bar, directly under the header, so it has room for
          the VS Code–style inline options and doesn't require the timeline
          to be expanded. */}
      <Show when={search.active()}>
        <div data-component="task-header-search">
          <TranscriptSearch />
        </div>
      </Show>
      {/* Expanded graph section: timeline + context bar + token breakdown.
          The section always reserves the height of all three rows, so the
          header keeps one height as a turn streams and the transcript never
          moves on a turn boundary. A row with no data shows a skeleton only
          while a turn is running; otherwise it stays empty. */}
      <Show when={expanded()}>
        <div data-component="task-header-graph">
          <Show
            when={hasTimeline()}
            fallback={
              <div class="task-header-skeleton-chart" aria-hidden="true">
                <Show when={busy()}>
                  <For each={[14, 22, 10, 18, 8]}>
                    {(h, i) => (
                      <div
                        class="task-header-skeleton"
                        style={{ height: `${h}px`, "animation-delay": `${i() * 80}ms` }}
                      />
                    )}
                  </For>
                </Show>
              </div>
            }
          >
            <TaskTimeline />
          </Show>
          <div data-slot="task-header-graph-row">
            <ContextProgress />
          </div>
          <Show when={tokens()}>
            {(tk) => <TaskUsage tokens={tk()} usage={session.modelUsage()} showCosts={session.showsUsageCosts()} />}
          </Show>
          <Show when={!tokens()}>
            <div class="task-header-tokens" aria-hidden="true">
              <Show when={busy()}>
                <div class="task-header-skeleton" style={{ width: "42px" }} />
                <div class="task-header-skeleton" style={{ width: "36px" }} />
                <div class="task-header-skeleton" style={{ width: "28px" }} />
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </Show>
  )
}
