import type { KilocodeSessionModelUsageResponse } from "@kilocode/sdk/v2"
import type { Part, TokenUsage } from "./parts"

export type SessionModelUsage = KilocodeSessionModelUsageResponse
export type SessionDollarTarget = { source: "local" | "cloud"; sessionID: string }

export type SessionCloseReason = "completed" | "error" | "interrupted" | "superseded"

// Message structure (simplified for webview)
export interface Message {
  id: string
  sessionID: string
  role: "user" | "assistant"
  content?: string
  parts?: Part[]
  createdAt: string
  time?: { created: number; completed?: number }
  agent?: string
  model?: { providerID: string; modelID: string; variant?: string }
  providerID?: string
  modelID?: string
  variant?: string
  mode?: string
  parentID?: string
  path?: { cwd: string; root: string }
  error?: { name: string; data?: Record<string, unknown> }
  sessionErrorID?: string
  summary?: { title?: string; body?: string; diffs?: unknown[] } | boolean
  cost?: number
  costRoute?: string
  tokens?: TokenUsage
  finish?: string
}

// File diff info (matches Snapshot.FileDiff from CLI backend)
export interface SessionFileDiff {
  file: string
  before: string
  after: string
  additions: number
  deletions: number
  status?: "added" | "deleted" | "modified"
}

// Session info (simplified for webview)
export interface SessionInfo {
  id: string
  parentID?: string | null
  title?: string
  createdAt: string
  updatedAt: string
  /** Agent the server last ran this session with. */
  agent?: string
  /** Model and effort the server last ran this session with; no variant means Default. */
  model?: { providerID: string; modelID: string; variant?: string }
  subagent?: { providerID: string; modelID: string } | null // fork_change - the session's own subagent model; null follows Settings
  goal?: {
    text: string
    active: boolean
    status?: "active" | "complete" | "blocked" | "paused"
    reason?: string
  } | null
  revert?: {
    messageID: string
    partID?: string
    snapshot?: string
    diff?: string
    workspace?: "restored" | "snapshots-disabled" | "unavailable" | "not-a-git-repo"
  } | null
  summary?: {
    additions: number
    deletions: number
    files: number
    diffs?: SessionFileDiff[]
  } | null
}

export interface ProjectSessionInfo extends SessionInfo {
  worktreeId: string | null
}

export type SessionUpdate = Partial<SessionInfo> & Pick<SessionInfo, "id">

// Cloud session info (from Kilo cloud API)
export interface CloudSessionInfo {
  session_id: string
  title: string | null
  created_at: string
  updated_at: string
}

export type MessageLoadMode = "replace" | "prepend" | "focus" | "reconcile"

// fork_change start - local session tags
export type SessionTag = { id: string; name: string; color: string; scope?: "global" }

export type SessionTagsState = {
  tags: SessionTag[]
  sessions: Record<string, string[]>
  /** Session IDs present only in legacy assignments for this view. */
  legacySessions?: string[]
}

export type SessionTagAction =
  | { type: "create"; sessionID: string; name: string; color: string; scope?: "global" | "project" }
  | {
      type: "update"
      id: string
      patch: Partial<Pick<SessionTag, "name" | "color">> & { scope?: "global" | "project" }
    }
  | { type: "assign"; sessionID: string; id: string; assigned: boolean }
  | { type: "delete"; id: string }

export type SessionTagError = "name" | "duplicate" | "missing" | "invalid" | "storage" | "project"
// fork_change end

// fork_change start - local session favorites
export type SessionFavoritesState = { sessions: string[] }

export type SessionFavoriteAction = { type: "set"; sessionID: string; favorite: boolean }

export type SessionFavoriteError = "invalid" | "storage"
// fork_change end
