import { describe, expect, it } from "bun:test"
import { createRoot } from "solid-js"
import { useGitDiff } from "../../webview-ui/src/hooks/useGitDiff"
import type { ExtensionMessage, WebviewMessage } from "../../webview-ui/src/types/messages"

type Posted = Extract<WebviewMessage, { type: "requestGitDiff" | "requestGitDiffBase" }>

function scene() {
  const handlers = new Set<(message: ExtensionMessage) => void>()
  const posted: Posted[] = []
  const vscode = {
    postMessage: (message: WebviewMessage) => {
      if (message.type === "requestGitDiff" || message.type === "requestGitDiffBase") posted.push(message)
    },
    onMessage: (handler: (message: ExtensionMessage) => void) => {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
  }
  const send = (message: ExtensionMessage) => {
    for (const handler of handlers) handler(message)
  }
  return { vscode, posted, send }
}

function mounted(run: () => ReturnType<typeof useGitDiff>) {
  let dispose = () => {}
  let value!: ReturnType<typeof useGitDiff>
  createRoot((d) => {
    dispose = d
    value = run()
  })
  return { value, dispose }
}

function last(posted: Posted[], type: Posted["type"]) {
  const value = posted.at(-1)
  if (!value || value.type !== type) throw new Error(`Expected ${type} request`)
  return value
}

describe("useGitDiff", () => {
  it("writes a staged diff for the selected session", async () => {
    const { vscode, posted, send } = scene()
    const { value: diff, dispose } = mounted(() => useGitDiff(vscode))

    const first = diff.write("staged", "s1")
    const request = last(posted, "requestGitDiff")
    expect(request.requestId.startsWith("git-diff-")).toBe(true)
    expect(request).toMatchObject({ type: "requestGitDiff", sessionID: "s1", kind: "staged" })
    expect(diff.pending()).toBe(true)
    send({ type: "gitDiffResult", requestId: request.requestId, path: "staged_diff_output.txt" })
    await expect(first).resolves.toEqual({ path: "staged_diff_output.txt" })
    expect(diff.pending()).toBe(false)
    dispose()
  })

  it("writes a branch diff and maps an empty host result", async () => {
    const { vscode, posted, send } = scene()
    const { value: diff, dispose } = mounted(() => useGitDiff(vscode))

    const first = diff.write("staged")
    const firstRequest = last(posted, "requestGitDiff")
    send({ type: "gitDiffResult", requestId: firstRequest.requestId, path: "staged_diff_output.txt" })
    await first

    const second = diff.write("branch")
    const secondRequest = last(posted, "requestGitDiff")
    expect(secondRequest.requestId.startsWith("git-diff-")).toBe(true)
    expect(secondRequest.requestId).not.toBe(firstRequest.requestId)
    expect(secondRequest).toMatchObject({ type: "requestGitDiff", kind: "branch" })
    send({ type: "gitDiffResult", requestId: secondRequest.requestId, empty: true })
    await expect(second).resolves.toEqual({ empty: true })

    expect(diff.pending()).toBe(false)
    dispose()
  })

  it("rejects on host errors and clears pending", async () => {
    const { vscode, posted, send } = scene()
    const { value: diff, dispose } = mounted(() => useGitDiff(vscode))

    const failed = diff.write("unstaged")
    const request = last(posted, "requestGitDiff")
    expect(diff.pending()).toBe(true)
    send({ type: "gitDiffError", requestId: request.requestId, error: "boom" })
    await expect(failed).rejects.toThrow("boom")
    expect(diff.pending()).toBe(false)
    dispose()
  })

  it("rejects a pending write when the hook is disposed", async () => {
    const { vscode, posted } = scene()
    const { value: diff, dispose } = mounted(() => useGitDiff(vscode))

    const cancelled = diff.write("local")
    last(posted, "requestGitDiff")
    expect(diff.pending()).toBe(true)
    dispose()
    await expect(cancelled).rejects.toThrow("Diff request cancelled")
    expect(diff.pending()).toBe(false)
  })

  it("resolves the default branch and reports when it is missing", async () => {
    const { vscode, posted, send } = scene()
    const { value: diff, dispose } = mounted(() => useGitDiff(vscode))

    const first = diff.base("s1")
    const firstRequest = last(posted, "requestGitDiffBase")
    expect(firstRequest.requestId.startsWith("git-diff-base-")).toBe(true)
    expect(firstRequest).toMatchObject({ type: "requestGitDiffBase", sessionID: "s1" })
    send({ type: "gitDiffBaseResult", requestId: firstRequest.requestId, base: "main" })
    await expect(first).resolves.toBe("main")

    const second = diff.base()
    const secondRequest = last(posted, "requestGitDiffBase")
    expect(secondRequest.requestId.startsWith("git-diff-base-")).toBe(true)
    expect(secondRequest.requestId).not.toBe(firstRequest.requestId)
    send({ type: "gitDiffBaseResult", requestId: secondRequest.requestId })
    await expect(second).resolves.toBeUndefined()
    expect(diff.pending()).toBe(false)
    dispose()
  })

  it("keeps a new hook pending when an old hook response arrives", async () => {
    const { vscode, posted, send } = scene()
    const first = mounted(() => useGitDiff(vscode))
    const old = first.value.write("staged")
    const oldRequest = last(posted, "requestGitDiff")
    first.dispose()
    await expect(old).rejects.toThrow("Diff request cancelled")

    const second = mounted(() => useGitDiff(vscode))
    const current = second.value.write("staged")
    const currentRequest = last(posted, "requestGitDiff")
    expect(currentRequest.requestId).not.toBe(oldRequest.requestId)

    send({ type: "gitDiffResult", requestId: oldRequest.requestId, path: "stale.txt" })
    expect(second.value.pending()).toBe(true)
    send({ type: "gitDiffResult", requestId: currentRequest.requestId, path: "current.txt" })
    await expect(current).resolves.toEqual({ path: "current.txt" })
    second.dispose()
  })

  it("keeps a new base request pending when an old hook response arrives", async () => {
    const { vscode, posted, send } = scene()
    const first = mounted(() => useGitDiff(vscode))
    const old = first.value.base("s1")
    const oldRequest = last(posted, "requestGitDiffBase")
    expect(oldRequest.requestId.startsWith("git-diff-base-")).toBe(true)
    first.dispose()
    await expect(old).rejects.toThrow("Diff request cancelled")

    const second = mounted(() => useGitDiff(vscode))
    const current = second.value.base("s1")
    const currentRequest = last(posted, "requestGitDiffBase")
    expect(currentRequest.requestId.startsWith("git-diff-base-")).toBe(true)
    expect(currentRequest.requestId).not.toBe(oldRequest.requestId)
    let settled = false
    const observed = current.then((value) => {
      settled = true
      return value
    })

    send({ type: "gitDiffBaseResult", requestId: oldRequest.requestId, base: "stale" })
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)
    send({ type: "gitDiffBaseResult", requestId: currentRequest.requestId, base: "main" })
    await expect(observed).resolves.toBe("main")
    second.dispose()
  })

  it("ignores an unknown response requestId", async () => {
    const { vscode, posted, send } = scene()
    const { value: diff, dispose } = mounted(() => useGitDiff(vscode))
    const pending = diff.write("staged")
    const request = last(posted, "requestGitDiff")

    send({ type: "gitDiffResult", requestId: `${request.requestId}-foreign`, path: "wrong.txt" })
    expect(diff.pending()).toBe(true)
    send({ type: "gitDiffResult", requestId: request.requestId, path: "right.txt" })
    await expect(pending).resolves.toEqual({ path: "right.txt" })
    dispose()
  })

  it("does not settle a write for a malformed result", async () => {
    const { vscode, posted, send } = scene()
    const { value: diff, dispose } = mounted(() => useGitDiff(vscode))
    const pending = diff.write("staged")
    const request = last(posted, "requestGitDiff")

    const malformed = [
      { type: "gitDiffResult", requestId: request.requestId },
      { type: "gitDiffResult", requestId: request.requestId, empty: true, path: "wrong.txt" },
      { type: "gitDiffResult", requestId: request.requestId, empty: false, path: "wrong.txt" },
      { type: "gitDiffResult", requestId: request.requestId, path: "" },
      { type: "gitDiffResult", requestId: request.requestId, empty: true, path: undefined },
      { type: "gitDiffResult", requestId: request.requestId, empty: undefined, path: "wrong.txt" },
    ]
    for (const message of malformed) {
      send(message as unknown as ExtensionMessage)
      expect(diff.pending()).toBe(true)
    }
    send({ type: "gitDiffResult", requestId: request.requestId, path: "valid.txt" })
    await expect(pending).resolves.toEqual({ path: "valid.txt" })
    dispose()
  })

  it("rejects a pending base request when the hook is disposed", async () => {
    const { vscode, posted } = scene()
    const { value: diff, dispose } = mounted(() => useGitDiff(vscode))
    const pending = diff.base("s1")
    const request = last(posted, "requestGitDiffBase")
    expect(request.requestId.startsWith("git-diff-base-")).toBe(true)
    dispose()
    await expect(pending).rejects.toThrow("Diff request cancelled")
  })
})
