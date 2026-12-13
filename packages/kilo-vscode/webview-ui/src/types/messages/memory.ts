import type {
  MemoryCorrectResponse,
  MemoryConfigureResponse,
  MemoryDisableResponse,
  MemoryEnableResponse,
  MemoryCapturesResponse, // fork_change
  MemoryForgetResponse,
  MemoryPurgeResponse,
  MemoryRememberResponse,
  MemoryRebuildResponse,
  MemoryStatusResponse,
} from "@kilocode/sdk/v2"
import type { MemoryOperation as SharedMemoryOperation } from "@kilocode/kilo-memory/commands"
import type { MemorySchema } from "@kilocode/kilo-memory/schema"

export type MemorySourceFile = MemorySchema.Source

export type MemoryOperation = SharedMemoryOperation

export type MemoryResultOperation = MemoryOperation

export type MemoryOperationResponse =
  | MemoryEnableResponse
  | MemoryConfigureResponse
  | MemoryDisableResponse
  | MemoryStatusResponse
  | MemoryRebuildResponse
  | MemoryRememberResponse
  | MemoryCorrectResponse
  | MemoryForgetResponse
  | MemoryPurgeResponse

// fork_change start - persisted capture message contracts
export type MemoryCaptureOutcome = MemoryCapturesResponse["outcomes"][number]

export interface MemoryCaptureMessage {
  type: "memoryCapture"
  sessionID: string
  capture: MemoryCaptureOutcome
}

export interface MemoryCapturesLoadedMessage {
  type: "memoryCapturesLoaded"
  sessionID?: string
  outcomes: MemoryCaptureOutcome[]
}

export interface RequestMemoryCapturesMessage {
  type: "requestMemoryCaptures"
  sessionID?: string
}

// fork_change end
export interface MemoryLoadedMessage {
  type: "memoryLoaded"
  sessionID?: string
  status?: MemoryStatusResponse
  error?: string
}

export interface MemoryEventDetail {
  type?: "saved" | "skipped" | "recalled" | "error"
  message?: string
  reason?: string
  duplicateOf?: string
  tokens?: number
  operationCount?: number
  added?: number
  removed?: number
  skippedCount?: number
  sources?: string[]
  files?: string[]
}

export interface MemoryEventMessage {
  type: "memoryEvent"
  sessionID?: string
  detail: MemoryEventDetail
}

export interface MemoryOperationResultMessage {
  type: "memoryOperationResult"
  operation: MemoryResultOperation
  sessionID?: string
  ok: boolean
  status?: MemoryStatusResponse
  result?: MemoryOperationResponse
  error?: string
}

export interface RequestMemoryMessage {
  type: "requestMemory"
  sessionID?: string
}

export interface MemoryShowMessage {
  type: "memoryShow"
  sessionID?: string
  mode?: "status" | "show"
}

export interface MemoryOperationMessage {
  type: "memoryOperation"
  operation: MemoryOperation
  sessionID?: string
  mode?: "status" | "on" | "off"
  confirm?: boolean
  text?: string
  query?: string
  key?: string
  file?: MemorySourceFile
  section?: string
}
// fork_change start

export interface MemoryPromptMessage {
  type: "memoryPrompt"
  operation: "remember" | "forget"
  sessionID?: string
}
// fork_change end
