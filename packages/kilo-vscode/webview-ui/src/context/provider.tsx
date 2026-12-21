/**
 * Provider/model context
 * Manages available providers, models, and the global default selection.
 * Selection is now per-session — see session.tsx.
 */

import { batch, createContext, useContext, createSignal, createMemo, onCleanup } from "solid-js"
import type { ParentComponent, Accessor } from "solid-js"
import { useVSCode } from "./vscode"
import type { Provider, ProviderModel, ModelSelection, ExtensionMessage, ProviderAuthState } from "../types/messages"
import type { ProviderAuthMethod, ProviderFailure } from "@kilocode/sdk/v2/client"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { flattenModels, findModel as _findModel, isModelValid as isValid } from "./provider-utils"
import { KILO_AUTO } from "../../../src/shared/provider-model"

export type EnrichedModel = ProviderModel & { providerID: string; providerName: string }

// fork_change start - keep the restore signal in the existing provider context
type ProviderStartupEvent = { type: "selection"; sessionID?: string } | { type: "applied"; sessionID: string }

export const AgentManagerContext = createContext(false)
// fork_change end

interface ProviderContextValue {
  providers: Accessor<Record<string, Provider>>
  connected: Accessor<string[]>
  defaults: Accessor<Record<string, string>>
  organizationId: Accessor<string | null | undefined>
  ready: Accessor<boolean>
  /** A provider catalog read is in flight or has not settled yet. */
  loading: Accessor<boolean>
  defaultSelection: Accessor<ModelSelection>
  models: Accessor<EnrichedModel[]>
  findModel: (selection: ModelSelection | null) => EnrichedModel | undefined
  authMethods: Accessor<Record<string, ProviderAuthMethod[]>>
  authStates: Accessor<Record<string, ProviderAuthState>>
  byokRestricted?: Accessor<boolean>
  isModelValid: (selection: ModelSelection | null) => boolean
  /** The organization's Kilo catalog failed to load; the host retries until it recovers. */
  kiloUnavailable: Accessor<boolean>
  /** Typed reasons providers failed to load, so the UI can explain why instead of hiding them. */
  failures: Accessor<ProviderFailure[]>
  /** The last provider read failed, so the view has no provider data for this project. */
  loadFailed: Accessor<boolean>
  /** Registers the calling provider dialog, so a project switch closes it with that project's state. */
  trackDialog: () => void
  notifyStartup?: (event: ProviderStartupEvent) => void // fork_change
}

export const ProviderContext = createContext<ProviderContextValue>()

export const ProviderProvider: ParentComponent = (props) => {
  const vscode = useVSCode()
  const dialog = useDialog()
  // fork_change start - the provider owns the AM-only initial request phase
  const agentManager = useContext(AgentManagerContext)
  let phase: "initial" | "waiting" | "open" = agentManager ? "initial" : "open"
  let projectID: string | undefined
  let sessionID: string | undefined
  const release = () => {
    if (phase === "open") return false
    phase = "open"
    projectID = undefined
    sessionID = undefined
    request()
    return true
  }
  // fork_change end

  const [providers, setProviders] = createSignal<Record<string, Provider>>({})
  const [connected, setConnected] = createSignal<string[]>([])
  const [defaults, setDefaults] = createSignal<Record<string, string>>({})
  const [organizationId, setOrganizationId] = createSignal<string | null>()
  const [ready, setReady] = createSignal(false)
  const [loading, setLoading] = createSignal(true)
  const [defaultSelection, setDefaultSelection] = createSignal<ModelSelection>(KILO_AUTO)
  const [authMethods, setAuthMethods] = createSignal<Record<string, ProviderAuthMethod[]>>({})
  const [authStates, setAuthStates] = createSignal<Record<string, ProviderAuthState>>({})
  const [byokRestricted, setByokRestricted] = createSignal(false)
  const [kiloUnavailable, setKiloUnavailable] = createSignal(false)
  const [failures, setFailures] = createSignal<ProviderFailure[]>([])
  const [loadFailed, setLoadFailed] = createSignal(false)
  // Provider dialogs that belong to one project's provider state, so a switch closes them
  // instead of every dialog the settings surface happens to have open.
  const [dialogs, setDialogs] = createSignal(0)

  function trackDialog() {
    setDialogs((count) => count + 1)
    let open = true
    onCleanup(() => {
      if (!open) return
      open = false
      setDialogs((count) => count - 1)
    })
  }

  const [loaded, setLoaded] = createSignal(false) // fork_change

  const models = createMemo<EnrichedModel[]>(() => flattenModels(providers()))

  function findModel(selection: ModelSelection | null): EnrichedModel | undefined {
    return _findModel(models(), selection)
  }

  function isModelValid(selection: ModelSelection | null): boolean {
    return isValid(providers(), connected(), selection)
  }

  // fork_change start - send the initial catalog request only after AM restore is resolved
  const request = () => {
    if (agentManager && loaded()) return
    vscode.postMessage({ type: "requestProviders" })
  }
  // fork_change end

  // fork_change start - keep message routing separate from provider loading
  const restore = (message: Extract<ExtensionMessage, { type: "agentManager.state" }>) => {
    const target = message.activeTarget
    if (
      target?.kind !== "session" ||
      target.projectId !== message.projectId ||
      !message.sessions.some((item) => item.id === target.sessionId && item.worktreeId === null)
    ) {
      release()
      return
    }
    if (phase === "waiting") {
      if (target.projectId !== projectID || target.sessionId !== sessionID) release()
      return
    }
    if (phase !== "initial") return
    phase = "waiting"
    projectID = target.projectId
    sessionID = target.sessionId
  }

  const cancel = (message: ExtensionMessage) => {
    if (phase !== "waiting") return
    if (message.type === "agentManager.revealSession") {
      if (message.sessionId !== sessionID) release()
      return
    }
    if (
      message.type !== "sessionError" &&
      message.type !== "error" &&
      message.type !== "sessionTurnClosed" &&
      message.type !== "sessionDeleted"
    )
      return
    if (!("sessionID" in message) || message.sessionID !== sessionID) return
    release()
  }
  // fork_change end

  // Register handler immediately (not in onMount) so we never miss
  // a providersLoaded message that arrives before the DOM mount.
  const unsubscribe = vscode.onMessage((message: ExtensionMessage) => {
    // fork_change start - resolve AM restore decisions from existing messages
    if (agentManager && message.type === "agentManager.state") {
      restore(message)
      return
    }
    if (agentManager) cancel(message)
    // fork_change end
    if (message.type === "providersReset") {
      // A different project is shown now, so no row from the previous read may survive.
      batch(() => {
        setLoading(true)
        setReady(false)
        setOrganizationId(undefined)
        setProviders({})
        setDefaults({})
        setConnected([])
        setAuthMethods({})
        setAuthStates({})
        setByokRestricted(false)
        setFailures([])
        setKiloUnavailable(false)
        setDefaultSelection(KILO_AUTO)
        setLoadFailed(false)
        setLoaded(false) // fork_change
        // A provider dialog belongs to one project, so it closes with that project's state;
        // an unrelated settings dialog stays open.
        if (dialogs() > 0 && dialog.active) dialog.close()
      })
      if (phase === "waiting") release() // fork_change
      return
    }
    if (message.type === "providersLoading") {
      batch(() => {
        setLoading(true)
        setReady(false)
        setOrganizationId(undefined)
        setProviders((prev) => {
          const next = { ...prev }
          delete next.kilo
          return next
        })
        setDefaults((prev) => {
          const next = { ...prev }
          delete next.kilo
          return next
        })
        setConnected((prev) => prev.filter((id) => id !== "kilo"))
        setFailures((prev) => prev.filter((item) => item.providerID !== "kilo"))
        setLoadFailed(false)
      })
      return
    }
    if (message.type !== "providersLoaded") return

    setLoaded(message.loadFailed !== true) // fork_change

    batch(() => {
      setLoading(false)
      setProviders(message.providers)
      setConnected(message.connected)
      setDefaults(message.defaults)
      setOrganizationId(message.ready === false ? undefined : (message.organizationId ?? null))
      setReady(message.ready ?? true)
      setDefaultSelection(message.defaultSelection)
      setAuthMethods(message.authMethods)
      setAuthStates(message.authStates)
      if (message.byokRestricted !== undefined) {
        if (message.byokRestricted && !byokRestricted() && dialogs() > 0 && dialog.active) dialog.close()
        setByokRestricted(message.byokRestricted)
      }
      setKiloUnavailable(message.kiloUnavailable ?? false)
      setFailures(message.failures ?? [])
      setLoadFailed(message.loadFailed === true)
    })
  })

  onCleanup(unsubscribe)

  // fork_change start
  if (phase === "open") request()
  // fork_change end

  const fallback = setTimeout(() => {
    // fork_change start
    if (!loaded()) {
      // fork_change end
      if (!release()) request() // fork_change
    }
  }, 3000)

  const unsubReady = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "extensionDataReady") return
    unsubReady()
    if (phase !== "open") return // fork_change
    clearTimeout(fallback)
    // fork_change start
    if (!loaded()) {
      // fork_change end
      vscode.postMessage({ type: "requestProviders" })
    }
  })

  onCleanup(() => {
    phase = "open" // fork_change
    unsubReady()
    clearTimeout(fallback)
  })

  const value: ProviderContextValue = {
    providers,
    connected,
    defaults,
    organizationId,
    ready,
    loading,
    defaultSelection,
    models,
    findModel,
    authMethods,
    authStates,
    byokRestricted,
    isModelValid,
    kiloUnavailable,
    failures,
    loadFailed,
    trackDialog,
    // fork_change start
    notifyStartup(event) {
      if (!agentManager || phase === "open") return
      if (event.type === "applied") {
        if (phase === "waiting" && event.sessionID === sessionID) release()
        return
      }
      if (phase === "waiting" && event.sessionID !== sessionID) release()
    },
    // fork_change end
  }

  return <ProviderContext.Provider value={value}>{props.children}</ProviderContext.Provider>
}

export function useProvider(): ProviderContextValue {
  const context = useContext(ProviderContext)
  if (!context) {
    throw new Error("useProvider must be used within a ProviderProvider")
  }
  return context
}
