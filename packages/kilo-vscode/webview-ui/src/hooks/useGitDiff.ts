// fork_change - new file
import { onCleanup } from "solid-js"
import type { Accessor } from "solid-js"
import type { ExtensionMessage, GitDiffKind, WebviewMessage } from "../types/messages"
import { createContextRequests } from "./context-requests"

export type { GitDiffKind } from "../types/messages"

export type GitDiffWrite = { path: string } | { empty: true }

interface VSCodeContext {
  postMessage: (message: WebviewMessage) => void
  onMessage: (handler: (message: ExtensionMessage) => void) => () => void
}

export interface GitDiff {
  pending: Accessor<boolean>
  /** Write the selected git diff to a file and return the workspace-relative path to attach. */
  write: (kind: GitDiffKind, sessionID?: string) => Promise<GitDiffWrite>
  /** Resolve the default branch label for the branch diff; undefined when none was found. */
  base: (sessionID?: string) => Promise<string | undefined>
}

export function useGitDiff(vscode: VSCodeContext): GitDiff {
  const instance = crypto.randomUUID()
  const writeRequests = createContextRequests(`git-diff-${instance}`, 15_000, "Timed out while writing diff")
  const baseRequests = createContextRequests(
    `git-diff-base-${instance}`,
    15_000,
    "Timed out while resolving branch base",
  )

  const unsubscribe = vscode.onMessage((message) => {
    if (message.type === "gitDiffResult") {
      const empty = "empty" in message ? message.empty : undefined
      const path = "path" in message ? message.path : undefined
      if (empty === true && !("path" in message)) {
        writeRequests.settle(message.requestId, (req) => req.resolve(""))
        return
      }

      if (typeof path === "string" && path.length > 0 && !("empty" in message)) {
        writeRequests.settle(message.requestId, (req) => req.resolve(path))
      }
      return
    }

    if (message.type === "gitDiffError") {
      writeRequests.settle(message.requestId, (req) => req.reject(new Error(message.error)))
      return
    }

    if (message.type === "gitDiffBaseResult") {
      baseRequests.settle(message.requestId, (req) => req.resolve(message.base ?? ""))
    }
  })

  onCleanup(() => {
    unsubscribe()
    writeRequests.dispose("Diff request cancelled", true)
    baseRequests.dispose("Diff request cancelled", true)
  })

  const write = async (kind: GitDiffKind, sessionID?: string) => {
    const path = await writeRequests.request((requestId) => {
      vscode.postMessage({ type: "requestGitDiff", requestId, sessionID, kind })
    })
    return path === "" ? ({ empty: true } as const) : { path }
  }

  const base = async (sessionID?: string) => {
    const value = await baseRequests.request((requestId) => {
      vscode.postMessage({ type: "requestGitDiffBase", requestId, sessionID })
    })
    return value === "" ? undefined : value
  }

  return { pending: writeRequests.pending, write, base }
}
