import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cli, until } from "../helpers/cli-transport"

const { KiloProvider } = await import("../../src/KiloProvider")

type Message = { type: string; message?: string; error?: string } & Record<string, unknown>
type Internals = {
  checkpoints: Map<string, Promise<void>>
  connectionState: string
  handleDeleteSession(sessionID: string): Promise<void>
  handleCreateSession(): Promise<void>
  handleUndoCompact(sessionID: string, messageID: string): Promise<void>
  handleResumeSession(sessionID: string, messageID: string, requestID: string): Promise<void>
  handleSendMessage(text: string, messageID?: string, sessionID?: string): Promise<void>
  handleSendCommand(command: string, args: string, messageID?: string, sessionID?: string): Promise<void>
  handleUpdateConfig(
    config: object,
    project: object,
    globalUnset: string[][],
    projectUnset: string[][],
    globalBindingId?: string,
    projectBindingId?: string,
  ): Promise<void>
  bindingsFor(directory: string, targets: object): { global: { id: string }; project?: { id: string } }
}

const open: (() => void)[] = []

afterEach(() => {
  for (const close of open.splice(0).reverse()) close()
})

const session = {
  id: "ses_new",
  slug: "new",
  projectID: "prj",
  title: "New",
  version: "1",
  time: { created: 1, updated: 1 },
}

/**
 * A provider on a real connection service. `lose` names the request during which the connection
 * goes away; the CLI still answers, so a step that kept its client completes.
 */
async function setup(lose: string, answers: Record<string, unknown> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "kilo-client-loss-"))
  const backend = cli((route, request) => {
    const key = `${request.method} ${route}`
    if (key === lose) backend.service.disconnect()
    if (key in answers) return Response.json(answers[key])
    return undefined
  })
  await backend.service.connect(directory)
  const sent: Message[] = []
  const provider = new KiloProvider({} as never, backend.service, undefined, {
    projectDirectory: directory,
    rootDirectory: () => directory,
  })
  Object.assign(provider, { postMessage: (message: Message) => sent.push(message), connectionState: "connected" })
  open.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => backend.dispose(),
    () => provider.dispose(),
  )
  return { ...backend, directory, sent, internal: provider as unknown as Internals }
}

const failures = (sent: Message[]) =>
  sent.filter((item) => item.type === "error" || item.type.endsWith("Failed")).map((item) => item.message ?? item.error)

describe("KiloProvider when the connection goes away between two requests", () => {
  test("deletes the session after stopping its processes", async () => {
    const state = await setup("POST /background-process/session/ses_old/stop", { "DELETE /session/ses_old": true })
    await state.internal.handleDeleteSession("ses_old")

    expect(failures(state.sent)).toEqual([])
    expect(state.requests).toContain("DELETE /session/ses_old")
    expect(state.sent).toContainEqual({ type: "sessionDeleted", sessionID: "ses_old" })
  })

  test("creates the session after reading the sandbox default", async () => {
    const state = await setup("GET /config", { "POST /session": session })
    await state.internal.handleCreateSession()

    expect(failures(state.sent)).toEqual([])
    expect(state.sent.some((item) => item.type === "sessionCreated")).toBe(true)
  })

  test("removes the compaction marker after its summary", async () => {
    const state = await setup("DELETE /session/ses_old/message/msg_summary", {
      "GET /session/ses_old/message": [
        { info: { id: "msg_marker", role: "user" }, parts: [{ type: "compaction" }] },
        { info: { id: "msg_summary", role: "assistant", parentID: "msg_marker", summary: true }, parts: [] },
      ],
      "DELETE /session/ses_old/message/msg_summary": true,
      "DELETE /session/ses_old/message/msg_marker": true,
    })
    await state.internal.handleUndoCompact("ses_old", "msg_marker")

    expect(failures(state.sent)).toEqual([])
    expect(state.requests).toContain("DELETE /session/ses_old/message/msg_marker")
  })

  test("resumes the session after its checkpoint settles", async () => {
    const state = await setup("")
    const checkpoint = Promise.withResolvers<void>()
    state.internal.checkpoints.set("ses_old", checkpoint.promise)
    const resuming = state.internal.handleResumeSession("ses_old", "msg_1", "req_1")
    state.service.disconnect()
    checkpoint.resolve()
    await resuming

    expect(state.sent).toEqual([{ type: "sessionResumeResult", sessionID: "ses_old", requestID: "req_1" }])
  })

  test("writes both config scopes after draining prompts", async () => {
    const target = { path: "kilo.jsonc", revision: "1", exists: true, writable: true, raw: {} }
    const targets = { global: { ...target, scope: "global" }, project: { ...target, scope: "project" } }
    const state = await setup("PATCH /config/overlay", {
      "PATCH /config/overlay": { effective: {}, targets },
      "GET /network": [],
      "GET /permission": [],
      "GET /question": [],
      "GET /suggestion": [],
    })
    const bindings = state.internal.bindingsFor(state.directory, targets)
    await state.internal.handleUpdateConfig(
      { username: "a" },
      { username: "b" },
      [],
      [],
      bindings.global.id,
      bindings.project?.id,
    )

    expect(failures(state.sent)).toEqual([])
    expect(state.requests.filter((item) => item === "PATCH /config/overlay")).toHaveLength(2)
  })

  test.each(["message", "command", "goal"] as const)("returns an unsent %s with a readable reason", async (kind) => {
    const state = await setup("GET /config", { "POST /session": session })
    if (kind === "message") await state.internal.handleSendMessage("hello", "msg_1")
    if (kind === "command") await state.internal.handleSendCommand("review", "", "msg_1")
    if (kind === "goal") await state.internal.handleSendCommand("goal", "ship it", "msg_1")

    expect(state.requests).toContain("POST /session")
    expect(failures(state.sent)).toEqual(["Not connected to CLI backend"])
  })
})

describe("KiloProvider while the event stream reopens", () => {
  test("deletes a session", async () => {
    const state = await setup("", { "DELETE /session/ses_old": true })
    state.states.length = 0
    state.close()
    await until(() => state.states.length > 0, "the drop is reported")
    await state.internal.handleDeleteSession("ses_old")

    expect(state.opened()).toBe(1)
    expect(failures(state.sent)).toEqual([])
    expect(state.sent).toContainEqual({ type: "sessionDeleted", sessionID: "ses_old" })
  })
})
