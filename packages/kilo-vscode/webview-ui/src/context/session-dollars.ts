import { showsDollars } from "@opencode-ai/core/kilocode/session-visibility"
import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js" // fork_change
import type {
  CloudSessionDataLoadedMessage,
  ExtensionMessage,
  Message,
  SessionDollarsLoadedMessage,
  SessionDollarTarget,
  SessionInfo,
  ToolPart,
  WebviewMessage,
} from "../types/messages"
import {
  buildCostBreakdown,
  buildFamilyCosts,
  buildFamilyLabelsFromTools,
  buildFamilyParentsFromTools,
  childID,
} from "./session-utils"

const LEASE = 30_000
// fork_change start - renew a visible decision before it lapses, so the price never drops out between leases
const EARLY = 5_000
const FLOOR = 1_000
// fork_change end

type Grant = { scope: string; route?: string; expiresAt: number }

export function createSessionDollars(input: {
  session: Accessor<string | undefined>
  cloud: Accessor<string | null>
  connected: Accessor<boolean>
  project: Accessor<string | undefined>
  directory: Accessor<string>
  active: Accessor<boolean>
  refreshUsage: () => void
  post: (message: WebviewMessage) => void
  listen: (handle: (message: ExtensionMessage) => void) => () => void
}) {
  const [revision, revise] = createSignal(0)
  const [local, updateLocal] = createSignal(0)
  const [reload, reloadPreview] = createSignal(0)
  const [blocked, block] = createSignal(false)
  const [identity, identify] = createSignal<string>()
  const [grant, setGrant] = createSignal<Grant & { view: SessionDollarTarget }>() // fork_change
  const [preview, setPreview] = createSignal<{ target: SessionDollarTarget; scope: string }>()
  // fork_change start
  let request:
    | { view: SessionDollarTarget; id: string; retry: () => void; lease: (expiresAt: number) => void }
    | undefined
  let refetch: (() => void) | undefined
  // fork_change end
  let cloud: { target: SessionDollarTarget; id: string } | undefined
  // A new object scopes decisions to this activation, even when switching away and back to the same id.
  const target = createMemo((): SessionDollarTarget | undefined => {
    if (!input.connected()) return
    input.project()
    input.directory()
    identity()
    revision()
    const id = input.session()
    if (!id) return
    if (!id.startsWith("cloud:")) return { source: "local", sessionID: id }
    const raw = input.cloud()
    reload()
    if (raw && `cloud:${raw}` === id) return { source: "cloud", sessionID: raw }
  })
  // fork_change start - local and focus ticks are not part of the view, so they cannot clear a shown price
  const view = createMemo(() => {
    const value = target()
    if (!value || blocked()) return
    return value
  })
  // fork_change end

  function load(message: SessionDollarsLoadedMessage) {
    const selected = view() // fork_change
    const pending = request
    // fork_change start
    if (!selected || !pending || pending.view !== selected || pending.id !== message.requestID) return
    if (message.source !== selected.source || message.sessionID !== selected.sessionID) return
    // fork_change end
    const value = message.data
    const now = Date.now()
    request = undefined
    // fork_change start - nothing clears before a request now, so a missing or hidden answer drops the shown decision here
    if (!message.scope) {
      setGrant(undefined)
      return
    }
    // fork_change end
    if (value?.status !== "visible" || !showsDollars(value, now) || !Number.isFinite(value.expiresAt ?? now)) {
      // fork_change start
      setGrant(undefined)
      pending.retry()
      // fork_change end
      return
    }
    const expiresAt = Math.min(now + LEASE, value.expiresAt ?? Infinity)
    // fork_change start
    const route = selected.source === "local" ? message.route : undefined
    setGrant({ view: selected, scope: message.scope, route, expiresAt })
    pending.lease(expiresAt)
    // fork_change end
  }

  onCleanup(
    input.listen((message) => {
      if (message.type === "profileData") {
        identify(message.data ? JSON.stringify([message.data.profile.email, message.data.currentOrgId]) : "")
        return
      }
      if (message.type === "profileStatus" && message.status === "expired") {
        revise((n) => n + 1)
        return
      }
      if (message.type === "sessionDollarsInvalidated") {
        batch(() => {
          if (message.local) return updateLocal((n) => n + 1)
          block(message.blocked === true)
          revise((n) => n + 1)
        })
        return
      }
      if (message.type === "sessionDollarsLoaded") load(message)
    }),
  )

  createEffect(() => {
    const view = target()
    if (view?.source !== "cloud" || blocked()) return
    const id = crypto.randomUUID()
    cloud = { target: view, id }
    input.post({ type: "requestCloudSessionData", sessionId: view.sessionID, requestID: id })
    onCleanup(() => (cloud = undefined))
  })

  // fork_change start - one fetch loop per view: leases renew early, and only expiry or a view change clears the price
  createEffect(() => {
    const selected = view()
    if (!selected) return
    let refresh: ReturnType<typeof setTimeout> | undefined
    let expiry: ReturnType<typeof setTimeout> | undefined
    let live = true
    const fetch = () => {
      if (!live) return
      clearTimeout(refresh)
      const id = crypto.randomUUID()
      request = { view: selected, id, retry, lease }
      input.post({ type: "requestSessionDollars", ...selected, requestID: id })
    }
    function retry() {
      if (!live) return
      clearTimeout(refresh)
      refresh = setTimeout(fetch, LEASE)
    }
    function lease(expiresAt: number) {
      if (!live) return
      const delay = expiresAt - Date.now()
      clearTimeout(refresh)
      clearTimeout(expiry)
      expiry = setTimeout(() => {
        setGrant(undefined)
        fetch()
      }, delay)
      if (delay - EARLY >= FLOOR) refresh = setTimeout(fetch, delay - EARLY)
    }
    refetch = () => {
      if (selected.source === "local") input.refreshUsage()
      fetch()
    }
    onCleanup(() => {
      live = false
      clearTimeout(refresh)
      clearTimeout(expiry)
      request = undefined
      refetch = undefined
      setGrant(undefined)
    })
    if (selected.source === "local") untrack(input.refreshUsage)
    fetch()
  })
  createEffect(
    on(
      local,
      () => {
        if (view()?.source === "local") refetch?.()
      },
      { defer: true },
    ),
  )
  createEffect(on(input.active, () => refetch?.(), { defer: true }))
  // fork_change end

  function previewCurrent(id: string, requestID: string) {
    return !blocked() && cloud?.id === requestID && cloud.target === target() && cloud.target.sessionID === id
  }

  function acceptPreview(message: CloudSessionDataLoadedMessage) {
    if (!cloud || !previewCurrent(message.cloudSessionId, message.requestID)) return false
    const accepted = cloud
    cloud = undefined
    setPreview({ target: accepted.target, scope: message.scope })
    return true
  }

  // fork_change start
  function current() {
    const selected = view()
    // fork_change end
    const value = grant()
    if (!selected || !value || value.view !== selected || Date.now() >= value.expiresAt) return // fork_change
    if (selected.source === "local") return value.route ? value : undefined // fork_change
    const loaded = preview()
    if (loaded?.target === selected && loaded.scope === value.scope) return value // fork_change
  }

  return { current, previewCurrent, acceptPreview, reloadPreview: () => reloadPreview((n) => n + 1) }
}

export function dollarBreakdown(input: {
  grant: Accessor<Grant | undefined>
  session: Accessor<string | undefined>
  family: (id: string) => Set<string>
  members: Accessor<string[] | undefined>
  messages: (id: string) => Message[]
  tools: (id: string, messages: Message[]) => ToolPart[]
  sessions: Record<string, SessionInfo>
  label: () => string
}) {
  return createMemo(() => {
    const grant = input.grant()
    const id = input.session()
    if (!grant || !id) return []
    // A raw Cloud transcript isn't authority for any local child it references.
    const family = new Set([id])
    const members = grant.route ? input.members() : undefined
    if (members) {
      const allowed = new Set(members)
      for (const child of input.family(id)) if (allowed.has(child)) family.add(child)
    }
    const messages: Record<string, Message[]> = {}
    for (const sid of family) messages[sid] = input.messages(sid)
    const tools = (sid: string) => input.tools(sid, messages[sid] ?? [])
    const parents = buildFamilyParentsFromTools(family, tools)
    const labels = buildFamilyLabelsFromTools(family, tools)
    for (const sid of family) messages[sid] = messages[sid].filter((item) => item.costRoute === grant.route)
    const costs = buildFamilyCosts(family, messages, input.sessions, parents)
    if (!costs.size) return []
    return buildCostBreakdown(id, costs, labels, input.label())
  })
}

export function visibleFamily(root: string, tools: Parameters<typeof buildFamilyParentsFromTools>[1]) {
  const family = new Set([root])
  for (const id of family) {
    for (const part of tools(id)) {
      const child = childID(part)
      if (child) family.add(child)
    }
  }
  return family
}
