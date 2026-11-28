/** @jsxImportSource solid-js */
/**
 * StoryProviders — wraps composite stories with all required contexts.
 *
 * Instead of instantiating the full VSCodeProvider → ServerProvider → SessionProvider
 * chain (which requires a real extension host / SSE connection), we provide mock
 * context values directly. Where a real provider is safe to instantiate without an
 * extension host (VSCodeProvider, ServerProvider, ProviderProvider), we use the real
 * thing so components that call useVSCode()/useServer()/useProvider()/useIndexing()
 * don't throw.
 */

import { createSignal, createMemo, onCleanup, onMount, type Component, type ParentComponent } from "solid-js"
import { getVSCodeAPI, VSCodeProvider } from "../context/vscode"
import { SessionTagsProvider } from "../context/session-tags"
import { SessionFavoritesProvider } from "../context/session-favorites" // fork_change
import { createSessionBtw } from "../context/session-btw" // fork_change
import { post } from "../utils/webview-message"
import { ServerProvider } from "../context/server"
import { FeedbackProvider } from "../context/feedback"
import { ProviderContext } from "../context/provider"
import { flattenModels, findModel as _findModel } from "../context/provider-utils"
import type { EnrichedModel } from "../context/provider" // fork_change
import { ConfigProvider, ConfigContext } from "../context/config"
import { DisplayProvider } from "../context/display"
import { DataProvider, type OpenDiffFn, type OpenFileFn } from "@kilocode/kilo-ui/context/data"
import { DiffComponentProvider } from "@kilocode/kilo-ui/context/diff"
import { CodeComponentProvider } from "@kilocode/kilo-ui/context/code"
import { FileComponentProvider } from "@kilocode/kilo-ui/context/file"
import { DialogProvider } from "@kilocode/kilo-ui/context/dialog"
import { Toast } from "@kilocode/kilo-ui/toast" // fork_change
import { MarkedProvider } from "@kilocode/kilo-ui/context/marked"
import { I18nProvider, pluralCategory, pluralKey } from "@kilocode/kilo-ui/context"
import type { UiI18nPluralKey } from "@kilocode/kilo-ui/context"
import { Diff } from "@kilocode/kilo-ui/diff"
import { Code } from "@kilocode/kilo-ui/code"
import { File } from "@kilocode/kilo-ui/file"
import { SessionContext } from "../context/session"
import { NotificationsContext } from "../context/notifications"
import { LanguageContext } from "../context/language"
import { IndexingProvider } from "../context/indexing"
import { KiloEmbeddingModelsProvider } from "../context/kilo-embedding-models"
import { MemoryProvider } from "../context/memory"
import { TranscriptSearchProvider } from "../context/transcript-search"
import { dict as uiEn } from "@kilocode/kilo-ui/i18n/en"
import { dict as appEn } from "../i18n/en"
import { dict as amEn } from "../../agent-manager/i18n/en"
import { dict as kiloEn } from "@kilocode/kilo-i18n/en"
import { hasIndexingPlugin } from "@kilocode/kilo-indexing/detect"
import { resolveTemplate } from "../context/language-utils"
import type {
  Config,
  FeatureFlags,
  KilocodeNotification,
  PermissionRequest,
  ProviderAuthState,
  SessionCloseReason,
  QuestionRequest,
  SuggestionRequest,
  // fork_change start - local session favorites story state
  SessionFavoritesState,
  // fork_change end
  SessionTagsState,
} from "../types/messages"

type PluginSpec = string | [string, Record<string, unknown>]
const empty: SessionTagsState = { tags: [], sessions: {} }
// fork_change start - local session favorites story state
const emptyFavorites: SessionFavoritesState = { sessions: [] }
// fork_change end

// Merged English dictionary (same merge order as the real LanguageProvider)
const dict: Record<string, string> = { ...appEn, ...amEn, ...uiEn, ...kiloEn }

/** Story-local translator. Usable outside the provider tree, unlike useLanguage. */
export function t(key: string, params?: Record<string, string | number | boolean | undefined>) {
  return resolveTemplate(dict[key] ?? key, params)
}

const plural = (key: UiI18nPluralKey, count: number, params?: Record<string, string | number | boolean>) =>
  t(pluralKey(key, pluralCategory("en", count)), { ...params, count })

// ---------------------------------------------------------------------------
// Default mock data (empty session)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Mock providers — pre-loaded Kilo Gateway model for stories
// ---------------------------------------------------------------------------

const MOCK_PROVIDERS = {
  kilo: {
    id: "kilo",
    name: "Kilo",
    env: [] as string[],
    models: {
      "anthropic/claude-sonnet-4-6": {
        id: "anthropic/claude-sonnet-4-6",
        name: "Anthropic: Claude Sonnet 4.6",
        inputPrice: 0.003,
        outputPrice: 0.015,
        limit: { context: 200000, output: 8192 },
        variants: {
          low: { reasoningEffort: "low" },
          medium: { reasoningEffort: "medium" },
          high: { reasoningEffort: "high" },
        },
      },
    },
  },
}

const MOCK_MODELS = flattenModels(MOCK_PROVIDERS as any)

/** A synchronous mock ProviderContext — provides models without waiting for a postMessage round-trip. */
const MockProviderProvider: ParentComponent<{
  kiloAuth?: boolean
  training?: boolean
  loadFailed?: boolean
  models?: EnrichedModel[]
}> = (props) => {
  const models = createMemo(() =>
    (props.models /* fork_change */ ?? MOCK_MODELS).map((model) => ({
      ...model,
      mayTrainOnYourPrompts: props.training === true,
    })),
  )
  const value = {
    providers: () => MOCK_PROVIDERS as any,
    connected: () => ["kilo"],
    defaults: () => ({}),
    organizationId: () => null,
    ready: () => true,
    defaultSelection: () => ({ providerID: "kilo", modelID: "anthropic/claude-sonnet-4-6" }),
    models,
    findModel: (sel: any) => _findModel(models(), sel),
    authMethods: () => ({}),
    authStates: () => (props.kiloAuth ? { kilo: "oauth" } : {}) as Record<string, ProviderAuthState>,
    isModelValid: () => true,
    kiloUnavailable: () => false,
    failures: () => [],
    loadFailed: () => props.loadFailed === true,
    trackDialog: () => {},
  }
  return <ProviderContext.Provider value={value}>{props.children}</ProviderContext.Provider>
}

/** @deprecated use MockProviderProvider; kept for callers that still call dispatchMockProviders */
function dispatchMockProviders() {}

export const defaultMockData = {
  session: [],
  session_status: {},
  session_diff: {},
  message: {} as Record<string, any[]>,
  part: {} as Record<string, any[]>,
  permission: {} as Record<string, any[]>,
  question: {},
  provider: { all: new Map(), connected: [], default: {} },
}

// ---------------------------------------------------------------------------
// Mock NotificationsContext value
// ---------------------------------------------------------------------------

function noop() {}

export const StorySessionTags: Component<{ state: SessionTagsState; fail?: boolean }> = (props) => {
  onMount(() => {
    if (props.fail) {
      const api = getVSCodeAPI()
      const original = api.postMessage.bind(api)
      const fail = (message: Parameters<typeof api.postMessage>[0]) => {
        original(message)
        if (message.type !== "sessionTagAction") return
        queueMicrotask(() =>
          post({ type: "sessionTagResult", requestID: message.requestID, ok: false, error: "storage" }),
        )
      }
      api.postMessage = fail
      onCleanup(() => {
        if (api.postMessage === fail) api.postMessage = original
      })
    }
    queueMicrotask(() => post({ type: "sessionTagsLoaded", state: props.state }))
  })
  return null
}

// fork_change start - mock local session favorites host responses
export const StorySessionFavorites: Component<{ state: SessionFavoritesState; fail?: boolean }> = (props) => {
  onMount(() => {
    if (props.fail) {
      const api = getVSCodeAPI()
      const original = api.postMessage.bind(api)
      const fail = (message: Parameters<typeof api.postMessage>[0]) => {
        original(message)
        if (message.type !== "sessionFavoriteAction") return
        queueMicrotask(() =>
          post({ type: "sessionFavoriteResult", requestID: message.requestID, ok: false, error: "storage" }),
        )
      }
      api.postMessage = fail
      onCleanup(() => {
        if (api.postMessage === fail) api.postMessage = original
      })
    }
    queueMicrotask(() => post({ type: "sessionFavoritesLoaded", state: props.state }))
  })
  return null
}
// fork_change end

function mockNotificationsValue(items: KilocodeNotification[] = []) {
  return {
    notifications: () => items,
    filteredNotifications: () => items,
    dismiss: noop,
  }
}

// ---------------------------------------------------------------------------
// Mock SessionContext value — only the subset used by components
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function merge(target: Record<string, unknown>, source: Record<string, unknown>) {
  const result: Record<string, unknown> = { ...target }
  for (const [key, value] of Object.entries(source)) {
    const prev = result[key]
    if (isRecord(value) && isRecord(prev)) {
      result[key] = merge(prev, value)
      continue
    }
    result[key] = value
  }
  return result
}

export function mockSessionValue(overrides?: {
  id?: string
  permissions?: PermissionRequest[]
  questions?: QuestionRequest[]
  suggestions?: SuggestionRequest[]
  status?: string
  closeReason?: SessionCloseReason
}) {
  const id = overrides?.id ?? "story-session-001"
  const permissions = overrides?.permissions ?? []
  const qs = overrides?.questions ?? []
  const suggestions = overrides?.suggestions ?? []
  const status = (overrides?.status ?? "idle") as "idle" | "busy"

  return {
    currentSessionID: () => id,
    currentSession: () => ({
      id,
      title: "Story session",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    setCurrentSessionID: noop,
    sessions: () => [],
    removedSessions: () => new Set<string>(),
    status: () => status,
    statusInfo: () => ({ type: status }),
    closeReason: () => overrides?.closeReason,
    statusText: () => (status === "idle" ? undefined : "Thinking…"),
    busyTiming: () => (status === "busy" ? { active: 2000, since: Date.now() } : undefined),
    loading: () => false,
    loadingOlderMessages: () => false,
    hasOlderMessages: () => false,
    submitting: () => false,
    isSubmitting: () => false,
    canResume: () => false,
    resume: noop,
    draftSessionID: () => undefined,
    setDraftSessionID: noop,
    userClearedSession: () => false,
    messageMutation: () => undefined,
    messages: () => [],
    visibleMessages: () => [],
    userMessages: () => [],
    allMessages: () => ({}),
    allParts: () => ({}),
    allStatusMap: () => ({}),
    getParts: () => [],
    getSessionToolParts: () => [],
    getSessionToolCount: () => 0,
    dismissedBackgroundJobs: () => new Set<string>(),
    dismissBackgroundJobs: noop,
    isErrorHidden: () => false,
    hydrateParts: noop,
    todos: () => [],
    permissions: () => permissions,
    respondingPermissions: () => new Set<string>(),
    questions: () => qs,
    questionErrors: () => new Set<string>(),
    suggestions: () => suggestions,
    suggestionErrors: () => new Set<string>(),
    respondingSuggestions: () => new Set<string>(),
    scopedPermissions: (sid?: string) => (sid ? permissions.filter((p) => p.sessionID === sid) : permissions),
    scopedQuestions: (sid?: string) => (sid ? qs.filter((q) => q.sessionID === sid) : qs),
    scopedSuggestions: (sid?: string) => (sid ? suggestions.filter((item) => item.sessionID === sid) : suggestions),
    selected: () => ({ providerID: "kilo", modelID: "anthropic/claude-sonnet-4-6" }),
    modelForAgent: () => ({ providerID: "kilo", modelID: "anthropic/claude-sonnet-4-6" }),
    selectModel: noop,
    trackScopes: () => noop,
    costBreakdown: () => [],
    showsUsageCosts: () => false,
    contextUsage: () => undefined,
    modelUsage: () => undefined,
    agents: () => [{ name: "code", description: "Code mode", mode: "primary" as const }],
    allAgents: () => [{ name: "code", description: "Code mode", mode: "primary" as const }],
    skills: () => [],
    refreshSkills: noop,
    removeSkill: noop,
    removeAgent: noop,
    removeMcp: noop,
    mcpStatus: () => ({}),
    mcpLoading: () => null,
    connectMcp: noop,
    disconnectMcp: noop,
    mcpAuth: () => ({ needsAuth: [], busy: [] }),
    mcpRemoving: () => [],
    signInMcp: noop,
    cancelMcpSignIn: noop,
    resetMcpAuth: noop,
    mcpAuthResult: () => undefined,
    mcpBundles: () => [],
    refreshMcpBundles: noop,
    selectedAgent: () => "code",
    selectAgent: noop,
    getSessionAgent: () => "code",
    setSessionModel: noop,
    setSessionAgent: noop,
    setSessionVariant: noop,
    revert: () => undefined,
    revertedCount: () => 0,
    summary: () => undefined,
    worktreeStats: () => undefined,
    revertSession: noop,
    unrevertSession: noop,
    favoriteModels: () => [],
    recentModels: () => [],
    modelUsageHistory: () => ({}),
    toggleFavorite: noop,
    moveFavorite: noop, // fork_change
    variantList: () => [],
    currentVariant: () => undefined,
    variantForAgent: () => undefined,
    variantPreference: () => undefined,
    selectVariant: noop,
    sendMessage: () => true,
    sendCommand: () => true,
    // fork_change start - deferred prompt sending for active turns
    deferMessage: () => true,
    deferredMessages: () => [],
    releaseDeferred: async () => false,
    cancelDeferred: async () => false,
    // fork_change end
    abort: noop,
    compact: noop,
    // fork_change start
    shake: noop,
    shaking: () => false,
    reasoningPreview: noop,
    reasoningCancel: noop,
    reasoningClear: noop,
    reasoningState: () => ({ keepTurns: 10, previewing: false, applying: false }),
    reasoningClearing: () => false,
    toolPreview: noop,
    toolCancel: noop,
    toolClear: noop,
    toolState: () => ({ keepTurns: 10, previewing: false, applying: false }),
    toolClearing: () => false,
    // fork_change end
    btw: createSessionBtw({ post: noop, usage: noop }), // fork_change
    respondToPermission: noop,
    replyToQuestion: noop,
    rejectQuestion: noop,
    closeQuestion: noop,
    acceptSuggestion: noop,
    dismissSuggestion: noop,
    createSession: noop,
    clearCurrentSession: noop,
    loadSessions: noop,
    loadMoreSessions: noop,
    sessionsHasMore: () => false,
    keepSessions: () => noop,
    sessionsLoadingMore: () => false,
    loadOlderMessages: () => false,
    selectSession: noop,
    // MessageList reads both on mount: `scrollBottomID` must be an accessor
    // because it is passed to `on(...)`. Omitting it throws and takes down
    // every chat story in the visual regression suite.
    scrollBottomID: () => undefined,
    consumeScrollBottom: () => false,
    deleteSession: noop,
    renameSession: noop,
    syncSession: noop,
    exportSessionTranscript: noop,
    cloudPreviewId: () => null,
    selectCloudSession: noop,
  }
}

// ---------------------------------------------------------------------------
// StoryProviders component
// ---------------------------------------------------------------------------

interface StoryProvidersProps {
  data?: any
  permissions?: PermissionRequest[]
  questions?: QuestionRequest[]
  suggestions?: SuggestionRequest[]
  notifications?: KilocodeNotification[]
  status?: string
  sessionID?: string
  sessionTags?: SessionTagsState | null
  failTags?: boolean
  // fork_change start - local session favorites story controls
  sessionFavorites?: SessionFavoritesState | null
  failFavorites?: boolean
  // fork_change end
  /** When provided, injects a mock ConfigContext with this config instead of the real ConfigProvider. */
  config?: Config
  features?: Partial<FeatureFlags>
  globalConfig?: Config
  projectConfig?: Config
  workspaceConfig?: Config
  onConfigChange?: (config: Config) => void
  onGlobalConfigChange?: (config: Config) => void
  onProjectConfigChange?: (config: Config) => void
  onOpenDiff?: OpenDiffFn
  onOpenFile?: OpenFileFn
  kiloAuth?: boolean
  training?: boolean
  /** When true, the mock provider context reports a failed provider read for this project. */
  loadFailed?: boolean
  models?: EnrichedModel[] // fork_change
  /** When true, renders children without the default 12px padding wrapper */
  noPadding?: boolean
}

/** Wraps children with either a mock ConfigContext (when config prop is given) or the real ConfigProvider. */
const ConfigWrapper: ParentComponent<{
  config?: Config
  features?: Partial<FeatureFlags>
  globalConfig?: Config
  projectConfig?: Config
  workspaceConfig?: Config
  onConfigChange?: (config: Config) => void
  onGlobalConfigChange?: (config: Config) => void
  onProjectConfigChange?: (config: Config) => void
}> = (props) => {
  if (props.config) {
    const scoped = props.globalConfig !== undefined || props.projectConfig !== undefined
    const [cfg, setCfg] = createSignal(props.config)
    const [global, setGlobal] = createSignal(props.globalConfig ?? props.config)
    const [project, setProject] = createSignal(props.projectConfig ?? props.config)
    // An unscoped story has no workspace layer of its own, so it stays empty and
    // no saved rule is presented as revocable.
    const [workspace, setWorkspace] = createSignal(props.workspaceConfig ?? {})
    const [settings, setSettings] = createSignal<Record<string, unknown>>({})
    const [dirty, setDirty] = createSignal(false)
    const features = createMemo(() => {
      const config = cfg() as Config & {
        plugin?: readonly PluginSpec[] | null
      }

      return {
        indexing: props.features?.indexing ?? hasIndexingPlugin(config.plugin ?? []),
        sandboxControls: props.features?.sandboxControls ?? false,
        backgroundSubagents: props.features?.backgroundSubagents ?? false,
        speechToText: props.features?.speechToText ?? true,
      }
    })

    const value = {
      config: createMemo(() => cfg()),
      globalConfig: createMemo(() => (scoped ? global() : cfg())),
      mergedGlobalConfig: createMemo(() => (scoped ? global() : cfg())),
      homeDir: () => undefined,
      globalDraft: () => ({}),
      globalEffectiveConfig: createMemo(() => (scoped ? global() : cfg())), // fork_change
      projectConfig: createMemo(() => (scoped ? project() : cfg())),
      // The workspace layer is its own scope: never fall back to the effective
      // config, or a saved rule would look workspace-supplied.
      workspaceConfig: createMemo(() => workspace()),
      projectBinding: () => undefined, // fork_change
      collections: () => ({}),
      settings,
      shortcuts: () => ({ bindings: {}, selection: false }),
      features,
      loading: () => false,
      isDirty: dirty,
      saving: () => false,
      // fork_change start
      applying: () => false,
      applyConfig: (partial: Partial<Config>) => {
        setCfg((prev) => {
          const next = merge(prev as Record<string, unknown>, partial as Record<string, unknown>) as Config
          props.onConfigChange?.(next)
          return next
        })
      },
      // fork_change end
      discarded: () => 0,
      blocked: () => false, // fork_change
      saveError: () => null,
      clearSaveError: noop,
      updateConfig: (partial: Partial<Config>) => {
        setCfg((prev) => {
          const next = merge(prev as Record<string, unknown>, partial as Record<string, unknown>) as Config
          props.onConfigChange?.(next)
          return next
        })
        setDirty(true)
      },
      updateGlobalConfig: (partial: Partial<Config>) => {
        const update = (prev: Config) => {
          const next = merge(prev as Record<string, unknown>, partial as Record<string, unknown>) as Config
          props.onGlobalConfigChange?.(next)
          props.onConfigChange?.(next)
          return next
        }
        if (scoped) setGlobal(update)
        if (!scoped) setCfg(update)
        setDirty(true)
      },
      updateProjectConfig: (partial: Partial<Config>) => {
        const update = (prev: Config) => {
          const next = merge(prev as Record<string, unknown>, partial as Record<string, unknown>) as Config
          props.onProjectConfigChange?.(next)
          props.onConfigChange?.(next)
          return next
        }
        if (scoped) setProject(update)
        if (!scoped) setCfg(update)
        setDirty(true)
      },
      updateSetting: (key: string, value: unknown) => {
        setSettings((prev) => ({ ...prev, [key]: value }))
        setDirty(true)
      },
      applySetting: (key: string, value: unknown, _writeKey?: string) => {
        setSettings((prev) => ({ ...prev, [key]: value }))
      },
      saveConfig: () => setDirty(false),
      discardConfig: () => setDirty(false),
    }
    return <ConfigContext.Provider value={value}>{props.children}</ConfigContext.Provider>
  }
  return <ConfigProvider>{props.children}</ConfigProvider>
}

export const StoryProviders: ParentComponent<StoryProvidersProps> = (props) => {
  const data = () => props.data ?? defaultMockData
  const session = mockSessionValue({
    id: props.sessionID,
    permissions: props.permissions,
    questions: props.questions,
    suggestions: props.suggestions,
    status: props.status,
  })
  const notifications = mockNotificationsValue(props.notifications)
  const [locale] = createSignal<"en">("en")
  return (
    <VSCodeProvider>
      <ServerProvider>
        <FeedbackProvider>
          <ConfigWrapper
            config={props.config}
            features={props.features}
            globalConfig={props.globalConfig}
            projectConfig={props.projectConfig}
            workspaceConfig={props.workspaceConfig}
            onConfigChange={props.onConfigChange}
            onGlobalConfigChange={props.onGlobalConfigChange}
            onProjectConfigChange={props.onProjectConfigChange}
          >
            <DisplayProvider>
              <MockProviderProvider
                kiloAuth={props.kiloAuth}
                training={props.training}
                loadFailed={props.loadFailed}
                models={props.models}
              >
                <DialogProvider>
                  <LanguageContext.Provider
                    value={{
                      locale,
                      setLocale: noop,
                      userOverride: () => "" as any,
                      t,
                    }}
                  >
                    {/* fork_change start - provide local session favorites to stories */}
                    <SessionFavoritesProvider>
                      {props.sessionFavorites === null ? null : (
                        <StorySessionFavorites
                          state={props.sessionFavorites ?? emptyFavorites}
                          fail={props.failFavorites ?? true}
                        />
                      )}
                      <SessionTagsProvider>
                        {props.sessionTags === null ? null : (
                          <StorySessionTags state={props.sessionTags ?? empty} fail={props.failTags ?? true} />
                        )}
                        <I18nProvider value={{ locale: () => "en", t, plural }}>
                          <NotificationsContext.Provider value={notifications}>
                            <SessionContext.Provider value={session as any}>
                              <MemoryProvider>
                                <IndexingProvider>
                                  <KiloEmbeddingModelsProvider>
                                    <DataProvider
                                      data={data()}
                                      directory="/project/"
                                      onOpenDiff={props.onOpenDiff}
                                      onOpenFile={props.onOpenFile}
                                    >
                                      <DiffComponentProvider component={Diff}>
                                        <CodeComponentProvider component={Code}>
                                          <FileComponentProvider component={File}>
                                            <MarkedProvider>
                                              <TranscriptSearchProvider>
                                                {props.noPadding ? (
                                                  props.children
                                                ) : (
                                                  <div style={{ padding: "12px" }}>{props.children}</div>
                                                )}
                                              </TranscriptSearchProvider>
                                            </MarkedProvider>
                                          </FileComponentProvider>
                                        </CodeComponentProvider>
                                      </DiffComponentProvider>
                                    </DataProvider>
                                  </KiloEmbeddingModelsProvider>
                                </IndexingProvider>
                              </MemoryProvider>
                            </SessionContext.Provider>
                          </NotificationsContext.Provider>
                        </I18nProvider>
                      </SessionTagsProvider>
                    </SessionFavoritesProvider>
                    {/* fork_change end */}
                  </LanguageContext.Provider>
                  {/* fork_change start - mount the toast region used by story error feedback */}
                  <Toast.Region />
                  {/* fork_change end */}
                </DialogProvider>
              </MockProviderProvider>
            </DisplayProvider>
          </ConfigWrapper>
        </FeedbackProvider>
      </ServerProvider>
    </VSCodeProvider>
  )
}
