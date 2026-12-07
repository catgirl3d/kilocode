import { afterEach, describe, expect, it } from "bun:test"
import * as vscode from "vscode"
import type { TuiAttentionSoundName } from "@kilocode/plugin/tui"
import { AttentionService, commandRules, cue, type AttentionNotice } from "../../src/services/attention/service"
import { SoundTriggers, classify, type SoundSource, type SoundTrigger } from "../../src/services/attention/audio-hooks"
import { defaults } from "../../src/services/attention/command-rules"
import { SoundMapSilent } from "../../src/shared/sound-map"
import type { KiloConnectionService } from "../../src/services/cli-backend/connection-service"
import type { SSEPayload } from "../../src/services/cli-backend/sdk-sse-adapter"
import { CustomSoundIDs, resolveSoundID } from "../../src/services/attention/sound"

function setup(
  opts: {
    approve?: () => boolean | Promise<boolean>
    details?: (sessionID: string, directory?: string) => Promise<Omit<AttentionNotice, "message"> | undefined>
    notifications?: boolean
    osNotifications?: boolean
    focused?: boolean | (() => boolean)
    visible?: boolean | ((sessionID: string) => boolean)
    os?: (notice: AttentionNotice) => void
    show?: (sessionID: string, directory?: string) => void
    action?: boolean
    capture?: boolean
    cue?: (trigger: SoundTrigger, source: SoundSource) => boolean
  } = {},
) {
  const sounds: TuiAttentionSoundName[] = []
  const cues: Array<{ trigger: SoundTrigger; source: SoundSource }> = []
  const messages: Array<{ message: string; style: "error" | "info" | "warning" }> = []
  const events: Array<(event: SSEPayload, directory?: string) => void> = []
  const states: Array<(state: "connecting" | "connected" | "disconnected" | "error") => void> = []
  const mocked = opts.notifications !== undefined || opts.osNotifications !== undefined
  const original = mocked ? vscode.workspace.getConfiguration : undefined
  const info = mocked ? vscode.window.showInformationMessage : undefined
  const warning = mocked ? vscode.window.showWarningMessage : undefined
  const failure = mocked ? vscode.window.showErrorMessage : undefined
  if (mocked) {
    ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
      () =>
        ({
          get: <T>(key: string, value?: T) => {
            if (key === "notifications") return opts.notifications as T
            if (key === "OSNotifications") return opts.osNotifications as T
            return value
          },
        }) as vscode.WorkspaceConfiguration
    ;(
      vscode.window as unknown as { showInformationMessage: typeof vscode.window.showInformationMessage }
    ).showInformationMessage = async (message: string) => {
      messages.push({ message, style: "info" })
      return (opts.action ? "Show" : undefined) as never
    }
    ;(vscode.window as unknown as { showWarningMessage: typeof vscode.window.showWarningMessage }).showWarningMessage =
      async (message: string) => {
        messages.push({ message, style: "warning" })
        return (opts.action ? "Show" : undefined) as never
      }
    ;(vscode.window as unknown as { showErrorMessage: typeof vscode.window.showErrorMessage }).showErrorMessage =
      async (message: string) => {
        messages.push({ message, style: "error" })
        return (opts.action ? "Show" : undefined) as never
      }
  }
  const connection = {
    onEvent: (handler: (event: SSEPayload) => void) => {
      events.push(handler)
      return () => undefined
    },
    onStateChange: (handler: (state: "connecting" | "connected" | "disconnected" | "error") => void) => {
      states.push(handler)
      return () => undefined
    },
  } as unknown as KiloConnectionService
  const service = new AttentionService(connection, {
    approve: opts.approve,
    details: opts.details,
    focused: () => (typeof opts.focused === "function" ? opts.focused() : (opts.focused ?? true)),
    visible: (sessionID) => (typeof opts.visible === "function" ? opts.visible(sessionID) : (opts.visible ?? false)),
    os: opts.os,
    show: opts.show,
    cue:
      opts.cue ??
      ((trigger, source) => {
        cues.push({ trigger, source })
        return true
      }),
  })
  if (opts.capture !== false) {
    ;(service as unknown as { notify: (sound: TuiAttentionSoundName) => void }).notify = (sound) => sounds.push(sound)
  }
  return {
    sounds,
    cues,
    messages,
    event: (event: SSEPayload, directory?: string) => events[0]?.(event, directory),
    state: (state: "connecting" | "connected" | "disconnected" | "error") => states[0]?.(state),
    service,
    restore: () => {
      if (!original || !info || !warning || !failure) return
      ;(
        vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }
      ).getConfiguration = original
      ;(
        vscode.window as unknown as { showInformationMessage: typeof vscode.window.showInformationMessage }
      ).showInformationMessage = info
      ;(
        vscode.window as unknown as { showWarningMessage: typeof vscode.window.showWarningMessage }
      ).showWarningMessage = warning
      ;(vscode.window as unknown as { showErrorMessage: typeof vscode.window.showErrorMessage }).showErrorMessage =
        failure
    },
  }
}

function event(value: unknown) {
  return value as SSEPayload
}

describe("AttentionService", () => {
  it("plays the upstream completion sound once after a completed turn closes", () => {
    const test = setup()
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "idle" } } }))
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "completed" } }))
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "completed" } }))

    expect(test.sounds).toEqual(["done"])
    test.service.dispose()
  })

  it("plays completion sounds only for parent agents", () => {
    const test = setup()
    test.event(event({ type: "session.status", properties: { sessionID: "child", status: { type: "retry" } } }))
    test.event(event({ type: "session.status", properties: { sessionID: "child", status: { type: "idle" } } }))
    test.event(
      event({
        type: "session.turn.close",
        properties: { sessionID: "child", parentID: "parent", reason: "completed" },
      }),
    )
    test.event(event({ type: "session.status", properties: { sessionID: "parent", status: { type: "busy" } } }))
    test.event(event({ type: "session.turn.close", properties: { sessionID: "parent", reason: "completed" } }))

    expect(test.sounds).toEqual(["done"])
    test.service.dispose()
  })

  it("cues subagent_done once per completed task settlement", () => {
    const test = setup()
    const settled = event({
      type: "session.task.settled",
      properties: { sessionID: "child", status: "completed", startedAt: 1 },
    })
    test.event(settled)
    test.event(settled)

    expect(test.cues).toEqual([{ trigger: "subagent_done", source: "agent" }])
    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it("reports a subagent failure through its settlement sound when the session error arrives first", () => {
    const test = setup()
    test.event(
      event({ type: "session.created", properties: { sessionID: "child", info: { id: "child", parentID: "s1" } } }),
    )
    test.event(event({ type: "session.status", properties: { sessionID: "child", status: { type: "busy" } } }))
    test.event(event({ type: "session.error", properties: { sessionID: "child", error: { name: "ApiError" } } }))
    test.event(
      event({
        type: "session.task.settled",
        properties: { sessionID: "child", status: "error", startedAt: 1 },
      }),
    )
    expect(test.cues).toEqual([{ trigger: "subagent_error", source: "agent" }])
    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it("does not play the generic error sound or toast for a child session", () => {
    const test = setup({ notifications: true, capture: false })
    test.event(
      event({ type: "session.created", properties: { sessionID: "child", info: { id: "child", parentID: "s1" } } }),
    )
    test.event(event({ type: "session.status", properties: { sessionID: "child", status: { type: "busy" } } }))
    test.event(event({ type: "session.error", properties: { sessionID: "child", error: { name: "ApiError" } } }))

    expect(test.cues).toEqual([])
    expect(test.messages).toEqual([])
    test.service.dispose()
    test.restore()
  })

  it("does not duplicate a cue when settlement error arrives before session error", () => {
    const test = setup()
    test.event(
      event({ type: "session.created", properties: { sessionID: "child", info: { id: "child", parentID: "s1" } } }),
    )
    test.event(event({ type: "session.status", properties: { sessionID: "child", status: { type: "busy" } } }))
    test.event(
      event({
        type: "session.task.settled",
        properties: { sessionID: "child", status: "error", startedAt: 1 },
      }),
    )
    test.event(event({ type: "session.error", properties: { sessionID: "child", error: { name: "ApiError" } } }))

    expect(test.cues).toEqual([{ trigger: "subagent_error", source: "agent" }])
    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it("ignores cancelled task settlements", () => {
    const test = setup()
    test.event(
      event({
        type: "session.task.settled",
        properties: { sessionID: "child", status: "cancelled", startedAt: 1 },
      }),
    )
    expect(test.cues).toEqual([])
    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it.each([{ "kilo.goal": { text: "Goal", active: false } }, {}])(
    "suppresses active goal completions but retains attention and restores normal completion after %j",
    (metadata) => {
      const test = setup()
      test.event(
        event({
          type: "sync",
          name: "session.updated.1",
          data: { sessionID: "s1", info: { metadata: { "kilo.goal": { text: "Goal", active: true } } } },
        }),
      )
      test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
      test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "completed" } }))
      expect(test.sounds).toEqual([])
      test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))
      test.event(event({ type: "permission.asked", properties: { id: "p1", sessionID: "s1" } }))
      test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
      test.event(event({ type: "session.error", properties: { sessionID: "s1", error: { name: "ApiError" } } }))
      expect(test.sounds).toEqual(["question", "permission", "error"])
      test.event(event({ type: "sync", name: "session.updated.1", data: { sessionID: "s1", info: { metadata } } }))
      test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
      test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "completed" } }))
      expect(test.sounds).toEqual(["question", "permission", "error", "done"])
      test.service.dispose()
    },
  )

  it("deduplicates question and permission requests", () => {
    const test = setup()
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))
    test.event(event({ type: "question.replied", properties: { requestID: "q1", sessionID: "s1" } }))
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))
    test.event(event({ type: "permission.asked", properties: { id: "p1", sessionID: "s1" } }))
    test.event(event({ type: "permission.asked", properties: { id: "p1", sessionID: "s1" } }))

    expect(test.sounds).toEqual(["question", "question", "permission"])
    test.service.dispose()
  })

  it("shows a VS Code notification when input is needed and Kilo is hidden", () => {
    const test = setup({ notifications: true, capture: false })
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))

    expect(test.messages).toEqual([{ message: "Kilo needs your input.", style: "info" }])
    test.service.dispose()
    test.restore()
  })

  it("delivers notifications when the sound cue is silenced", () => {
    const test = setup({ notifications: true, capture: false, cue: () => false })
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))

    expect(test.messages).toEqual([{ message: "Kilo needs your input.", style: "info" }])
    test.service.dispose()
    test.restore()
  })

  it("includes workspace and session details in VS Code notifications", async () => {
    const test = setup({
      notifications: true,
      capture: false,
      details: async () => ({ workspace: "kilo-vscode", session: "Add notifications" }),
    })
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))
    await Bun.sleep(0)

    expect(test.messages).toEqual([
      { message: "Kilo needs your input. Workspace: kilo-vscode | Session: Add notifications", style: "info" },
    ])
    test.service.dispose()
    test.restore()
  })

  it("shows completion and permission notifications", () => {
    const test = setup({ notifications: true, capture: false })
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "completed" } }))
    test.event(event({ type: "permission.asked", properties: { id: "p1", sessionID: "s1" } }))

    expect(test.messages).toEqual([
      { message: "Kilo task completed.", style: "info" },
      { message: "Kilo needs permission.", style: "warning" },
    ])
    test.service.dispose()
    test.restore()
  })

  it("shows child question and permission notifications without a cue", () => {
    const test = setup({ notifications: true, capture: false })
    test.event(
      event({ type: "session.created", properties: { sessionID: "child", info: { id: "child", parentID: "s1" } } }),
    )
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "child" } }))
    test.event(event({ type: "permission.asked", properties: { id: "p1", sessionID: "child" } }))

    expect(test.cues).toEqual([])
    expect(test.messages).toEqual([
      { message: "Kilo needs your input.", style: "info" },
      { message: "Kilo needs permission.", style: "warning" },
    ])
    test.service.dispose()
    test.restore()
  })

  it("fires both the OS and VS Code channels together while unfocused", async () => {
    const alerts: AttentionNotice[] = []
    const test = setup({
      notifications: true,
      osNotifications: true,
      focused: false,
      os: (notice) => alerts.push(notice),
      details: async () => ({ workspace: "kilo-vscode", session: "Add notifications" }),
      capture: false,
    })
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }), "C:\\repo")
    await Bun.sleep(0)

    // The OS toast is a transient, informational ping; the VS Code notification
    // persists as an actionable "Show" entry for when the user returns.
    expect(alerts).toEqual([
      { message: "Kilo needs your input.", workspace: "kilo-vscode", session: "Add notifications" },
    ])
    expect(test.messages).toEqual([
      { message: "Kilo needs your input. Workspace: kilo-vscode | Session: Add notifications", style: "info" },
    ])
    test.service.dispose()
    test.restore()
  })

  it("falls back to a VS Code notification when the OS channel is unavailable", () => {
    const test = setup({ notifications: true, osNotifications: true, focused: false, capture: false })
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))

    expect(test.messages).toEqual([{ message: "Kilo needs your input.", style: "info" }])
    test.service.dispose()
    test.restore()
  })

  it("skips the alert when the session becomes visible while details resolve", async () => {
    let visible = false
    const test = setup({
      notifications: true,
      capture: false,
      visible: () => visible,
      details: async () => {
        visible = true
        return { workspace: "kilo-vscode", session: "Add notifications" }
      },
    })
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))
    await Bun.sleep(0)

    expect(test.messages).toEqual([])
    test.service.dispose()
    test.restore()
  })

  it("uses the VS Code channel when the window regains focus while details resolve", async () => {
    const alerts: AttentionNotice[] = []
    let focused = false
    const test = setup({
      notifications: true,
      osNotifications: true,
      capture: false,
      focused: () => focused,
      os: (notice) => alerts.push(notice),
      details: async () => {
        focused = true
        return { workspace: "kilo-vscode", session: "Add notifications" }
      },
    })
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))
    await Bun.sleep(0)

    expect(alerts).toEqual([])
    expect(test.messages).toEqual([
      { message: "Kilo needs your input. Workspace: kilo-vscode | Session: Add notifications", style: "info" },
    ])
    test.service.dispose()
    test.restore()
  })

  it("focuses Kilo when the notification action is selected", async () => {
    const ids: string[] = []
    const test = setup({
      notifications: true,
      action: true,
      capture: false,
      show: (sessionID, directory) => ids.push(`${sessionID}:${directory}`),
    })
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }), "C:\\repo")
    await Promise.resolve()

    expect(ids).toEqual(["s1:C:\\repo"])
    test.service.dispose()
    test.restore()
  })

  it("suppresses VS Code notifications while Kilo is visible", () => {
    const test = setup({ notifications: true, visible: true, capture: false })
    test.event(event({ type: "permission.asked", properties: { id: "p1", sessionID: "s1" } }))

    expect(test.messages).toEqual([])
    test.service.dispose()
    test.restore()
  })

  it("notifies when a different Kilo session is visible", () => {
    const test = setup({ notifications: true, visible: (sessionID) => sessionID === "s2", capture: false })
    test.event(event({ type: "question.asked", properties: { id: "q1", sessionID: "s1" } }))
    test.event(event({ type: "question.asked", properties: { id: "q2", sessionID: "s2" } }))

    expect(test.messages).toEqual([{ message: "Kilo needs your input.", style: "info" }])
    test.service.dispose()
    test.restore()
  })

  it("stays silent for auto-approved permission requests", () => {
    const test = setup({ approve: () => true })
    test.event(event({ type: "permission.asked", properties: { id: "p1", sessionID: "s1" } }))
    test.event(event({ type: "permission.replied", properties: { requestID: "p1", sessionID: "s1" } }))

    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it("plays attention when auto-approval fails and the request remains pending", async () => {
    const test = setup({ approve: async () => false })
    test.event(event({ type: "permission.asked", properties: { id: "p1", sessionID: "s1" } }))
    await Bun.sleep(0)

    expect(test.sounds).toEqual(["permission"])
    test.service.dispose()
  })

  it("stays silent when a permission resolves before auto-approval failure settles", async () => {
    const approval = Promise.withResolvers<boolean>()
    const test = setup({ approve: () => approval.promise })
    test.event(event({ type: "permission.asked", properties: { id: "p1", sessionID: "s1" } }))
    test.event(event({ type: "permission.replied", properties: { requestID: "p1", sessionID: "s1" } }))
    approval.resolve(false)
    await Bun.sleep(0)

    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it("notifies after a terminal error closes the root session", () => {
    const test = setup()
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
    test.event(event({ type: "session.error", properties: { sessionID: "s1", error: { name: "ApiError" } } }))
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "idle" } } }))
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "interrupted" } }))

    expect(test.sounds).toEqual(["error"])
    test.service.dispose()
  })

  it("shows an error notification only after a terminal error closes", () => {
    const test = setup({ notifications: true, capture: false })
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
    test.event(event({ type: "session.error", properties: { sessionID: "s1", error: { name: "ApiError" } } }))
    expect(test.messages).toEqual([])
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "interrupted" } }))

    expect(test.messages).toEqual([{ message: "Kilo task stopped due to an error.", style: "error" }])
    test.service.dispose()
    test.restore()
  })

  it("does not report an error when the session retries", () => {
    // The sound stays immediate, as it always has: it is a local cue that
    // something happened. Only the notification waits for the turn to close, so
    // a retry that recovers reports "done" without a "task failed" toast.
    const test = setup({ notifications: true, capture: false })
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
    test.event(event({ type: "session.error", properties: { sessionID: "s1", error: { name: "ApiError" } } }))
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "retry" } } }))
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "completed" } }))

    expect(test.messages).toEqual([{ message: "Kilo task completed.", style: "info" }])
    test.service.dispose()
    test.restore()
  })

  it("stays silent when a turn is manually interrupted after becoming idle", () => {
    const test = setup()
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "idle" } } }))
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "interrupted" } }))

    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it("does not treat an aborted session error as requiring attention", () => {
    const test = setup()
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
    test.event(
      event({
        type: "session.error",
        properties: { sessionID: "s1", error: { name: "MessageAbortedError", data: { message: "Aborted" } } },
      }),
    )
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "interrupted" } }))

    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it("clears transitions when the backend disconnects", () => {
    const test = setup()
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
    test.state("disconnected")
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "idle" } } }))
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "completed" } }))

    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it("clears transitions when a session is deleted", () => {
    const test = setup()
    test.event(event({ type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } }))
    test.event(event({ type: "session.deleted", properties: { sessionID: "s1", info: { id: "s1" } } }))
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s1", reason: "completed" } }))
    test.event(event({ type: "session.status", properties: { sessionID: "s2", status: { type: "busy" } } }))
    test.event(event({ type: "sync", name: "session.deleted.1", data: { sessionID: "s2" } }))
    test.event(event({ type: "session.turn.close", properties: { sessionID: "s2", reason: "completed" } }))

    expect(test.sounds).toEqual([])
    test.service.dispose()
  })
})

describe("command and process cues", () => {
  function part(id: string, state: unknown, tool = "bash", sessionID = "s1") {
    return event({
      type: "message.part.updated",
      properties: {
        sessionID,
        time: 1,
        part: { id, sessionID, messageID: "m1", type: "tool", callID: id, tool, state },
      },
    })
  }

  function command(id: string, sessionID = "s1") {
    const running = part(
      id,
      { status: "running", input: { command: "bun test" }, metadata: { output: "" }, time: { start: 1 } },
      "bash",
      sessionID,
    )
    const completed = part(
      id,
      {
        status: "completed",
        input: { command: "bun test" },
        output: "ok",
        title: "bun test",
        metadata: { exit: 0 },
        time: { start: 1, end: 2 },
      },
      "bash",
      sessionID,
    )
    return [running, completed]
  }

  it("plays a command cue from a completed bash part without notifications", () => {
    const test = setup()
    test.event(
      part("p1", { status: "running", input: { command: "bun test" }, metadata: { output: "" }, time: { start: 1 } }),
    )
    test.event(
      part("p1", {
        status: "completed",
        input: { command: "bun test" },
        output: "ok",
        title: "bun test",
        metadata: { exit: 0 },
        time: { start: 1, end: 2 },
      }),
    )

    expect(test.cues).toEqual([{ trigger: "testSuccess", source: "agent" }])
    expect(test.sounds).toEqual([])
    expect(test.messages).toEqual([])
    test.service.dispose()
  })

  it("does not cue commands from a subagent session", () => {
    const test = setup()
    test.event(event({ type: "session.created", properties: { sessionID: "s2", info: { id: "s2", parentID: "s1" } } }))
    for (const item of command("p1", "s2")) test.event(item)

    expect(test.cues).toEqual([])
    test.service.dispose()
  })

  it("learns children from sync updates and cues a session that becomes regular", () => {
    const test = setup()
    test.event(event({ type: "sync", name: "session.updated.1", data: { sessionID: "s2", info: { parentID: "s1" } } }))
    for (const item of command("p1", "s2")) test.event(item)
    test.event(event({ type: "session.updated", properties: { sessionID: "s2", info: { id: "s2" } } }))
    for (const item of command("p2", "s2")) test.event(item)

    expect(test.cues).toEqual([{ trigger: "testSuccess", source: "agent" }])
    test.service.dispose()
  })

  it("learns a child from a sync create without a live duplicate", () => {
    const test = setup()
    test.event(event({ type: "sync", name: "session.created.1", data: { sessionID: "s2", info: { parentID: "s1" } } }))
    for (const item of command("p1", "s2")) test.event(item)

    expect(test.cues).toEqual([])
    test.service.dispose()
  })

  it("keeps a known child silent across a reconnect", () => {
    const test = setup()
    test.event(event({ type: "session.created", properties: { sessionID: "s2", info: { id: "s2", parentID: "s1" } } }))
    test.state("disconnected")
    test.state("connected")
    for (const item of command("p1", "s2")) test.event(item)

    expect(test.cues).toEqual([])
    test.service.dispose()
  })

  it("keeps compaction silent for a subagent session", () => {
    const test = setup()
    test.event(event({ type: "session.created", properties: { sessionID: "s2", info: { id: "s2", parentID: "s1" } } }))
    test.event(
      event({
        type: "message.part.updated",
        properties: {
          sessionID: "s2",
          time: 1,
          part: { id: "c1", sessionID: "s2", messageID: "m1", type: "compaction", auto: true },
        },
      }),
    )

    expect(test.cues).toEqual([])
    test.service.dispose()
  })

  it.each(["error", "disconnected"] as const)("keeps bash completion history across backend %s", (state) => {
    const test = setup()
    test.event(
      part("p1", { status: "running", input: { command: "bun test" }, metadata: { output: "" }, time: { start: 1 } }),
    )
    test.state(state)
    test.event(
      part("p1", {
        status: "completed",
        input: { command: "bun test" },
        output: "ok",
        title: "bun test",
        metadata: { exit: 0 },
        time: { start: 1, end: 2 },
      }),
    )

    expect(test.cues).toEqual([{ trigger: "testSuccess", source: "agent" }])
    test.service.dispose()
  })

  it("cues deploy start once when the shell process actually starts", () => {
    const test = setup()
    test.event(part("p1", { status: "running", input: { command: "bun run deploy" }, time: { start: 1 } }))
    test.event(
      part("p1", {
        status: "running",
        input: { command: "bun run deploy" },
        metadata: { output: "" },
        time: { start: 1 },
      }),
    )
    test.event(
      part("p1", {
        status: "running",
        input: { command: "bun run deploy" },
        metadata: { output: "" },
        time: { start: 1 },
      }),
    )

    expect(test.cues).toEqual([{ trigger: "deployStart", source: "agent" }])
    test.service.dispose()
  })

  it("ignores non-bash tools and manual compaction", () => {
    const test = setup()
    test.event(part("p1", { status: "completed", input: { command: "bun test" }, metadata: { exit: 0 } }, "read"))
    test.event(
      event({
        type: "message.part.updated",
        properties: {
          sessionID: "s1",
          time: 1,
          part: { id: "c1", sessionID: "s1", messageID: "m1", type: "compaction", auto: false },
        },
      }),
    )

    expect(test.cues).toEqual([])
    test.service.dispose()
  })

  it("cues background completion only on a live-to-terminal transition", () => {
    const test = setup()
    test.event(
      event({
        type: "background_process.updated",
        properties: { info: { id: "b1", sessionID: "s1", status: "running" }, scope: "session" },
      }),
    )
    test.event(
      event({
        type: "background_process.updated",
        properties: { info: { id: "b1", sessionID: "s1", status: "exited" }, scope: "session" },
      }),
    )

    expect(test.cues).toEqual([{ trigger: "backgroundDone", source: "agent" }])
    test.service.dispose()
  })

  it("keeps background completion silent for a subagent session", () => {
    const test = setup()
    test.event(event({ type: "session.created", properties: { sessionID: "s2", info: { id: "s2", parentID: "s1" } } }))
    test.event(
      event({
        type: "background_process.updated",
        properties: { info: { id: "b1", sessionID: "s2", status: "running" }, scope: "session" },
      }),
    )
    test.event(
      event({
        type: "background_process.updated",
        properties: { info: { id: "b1", sessionID: "s2", status: "exited" }, scope: "session" },
      }),
    )

    expect(test.cues).toEqual([])
    test.service.dispose()
  })

  it.each(["error", "disconnected"] as const)("keeps background process history across backend %s", (state) => {
    const test = setup()
    test.event(
      event({
        type: "background_process.updated",
        properties: { info: { id: "b1", sessionID: "s1", status: "running" }, scope: "session" },
      }),
    )
    test.state(state)
    test.event(
      event({
        type: "background_process.updated",
        properties: { info: { id: "b1", sessionID: "s1", status: "exited" }, scope: "session" },
      }),
    )

    expect(test.cues).toEqual([{ trigger: "backgroundDone", source: "agent" }])
    test.service.dispose()
  })

  it("clears command history when disposed", () => {
    const test = setup()
    test.event(
      part("p1", { status: "running", input: { command: "bun test" }, metadata: { output: "" }, time: { start: 1 } }),
    )
    test.service.dispose()
    test.event(
      part("p1", {
        status: "completed",
        input: { command: "bun test" },
        output: "ok",
        title: "bun test",
        metadata: { exit: 0 },
        time: { start: 1, end: 2 },
      }),
    )

    expect(test.cues).toEqual([])
  })

  it("cues automatic compaction once", () => {
    const test = setup()
    test.event(
      event({
        type: "message.part.updated",
        properties: {
          sessionID: "s1",
          time: 1,
          part: { id: "c1", sessionID: "s1", messageID: "m1", type: "compaction", auto: true },
        },
      }),
    )
    test.event(
      event({
        type: "message.part.updated",
        properties: {
          sessionID: "s1",
          time: 1,
          part: { id: "c1", sessionID: "s1", messageID: "m1", type: "compaction", auto: true },
        },
      }),
    )

    expect(test.cues).toEqual([{ trigger: "compaction", source: "agent" }])
    test.service.dispose()
  })
})

describe("cue configuration", () => {
  it("stays silent while sound notifications are disabled", () => {
    const original = vscode.workspace.getConfiguration
    const values: Record<string, unknown> = { enabled: false, soundSources: ["agent", "tasks", "terminal"] }
    ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
      () =>
        ({
          get: <T>(key: string, value?: T) => (key in values ? values[key] : value),
        }) as vscode.WorkspaceConfiguration
    expect(cue("buildSuccess", "agent")).toBe(false)
    expect(cue("done", "agent")).toBe(false)
    ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
      original
  })

  it("stays silent for a command trigger from a disabled source", () => {
    const original = vscode.workspace.getConfiguration
    const values: Record<string, unknown> = { enabled: true, soundSources: ["tasks"] }
    ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
      () =>
        ({
          get: <T>(key: string, value?: T) => (key in values ? values[key] : value),
        }) as vscode.WorkspaceConfiguration
    expect(cue("buildSuccess", "agent")).toBe(false)
    ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
      original
  })

  it("stays silent when a default trigger is set to none", () => {
    const original = vscode.workspace.getConfiguration
    const values: Record<string, unknown> = {
      enabled: true,
      soundSources: ["agent", "tasks", "terminal"],
      soundMap: { done: SoundMapSilent },
    }
    ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
      () =>
        ({
          get: <T>(key: string, value?: T) => (key in values ? values[key] : value),
        }) as vscode.WorkspaceConfiguration
    expect(cue("done", "agent")).toBe(false)
    ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
      original
  })
})

describe("command rules loader", () => {
  const original = vscode.workspace.getConfiguration

  function stub(value: { globalValue?: unknown; workspaceValue?: unknown }) {
    ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
      () =>
        ({
          inspect: () => value,
        }) as unknown as vscode.WorkspaceConfiguration
  }

  afterEach(() => {
    ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
      original
  })

  it("lets the user layer override built-in rules", () => {
    stub({ globalValue: { "npm test *": "none" } })
    expect(classify("npm test", commandRules())).toBeUndefined()
  })

  it("lets the workspace layer override the user layer", () => {
    stub({ globalValue: { "npm test *": "none" }, workspaceValue: { "npm test *": "test" } })
    expect(commandRules().at(-1)).toEqual({ pattern: "npm test *", action: "test" })
    expect(classify("npm test", commandRules())?.kind).toBe("test")
  })

  it("skips entries whose action is unknown or not a string", () => {
    stub({ globalValue: { "just test *": "test", "bad *": "explode", "worse *": 7 } })
    const rules = commandRules()
    expect(rules).toHaveLength(defaults.length + 1)
    expect(rules.at(-1)).toEqual({ pattern: "just test *", action: "test" })
  })
})

describe("attention defaults", () => {
  it("keeps attention sounds opt-in", async () => {
    const manifest = (await Bun.file(new URL("../../package.json", import.meta.url)).json()) as {
      contributes: {
        configuration: {
          properties: Record<
            string,
            {
              default?: unknown
              enum?: unknown[]
              scope?: string
              properties?: Record<string, unknown>
              items?: { enum?: unknown[] }
            }
          >
        }
      }
    }
    const properties = manifest.contributes.configuration.properties

    expect(properties["kilo-code.new.attention.enabled"]?.default).toBe(false)
    expect(properties["kilo-code.new.attention.notifications"]?.default).toBe(false)
    expect(properties["kilo-code.new.attention.OSNotifications"]?.default).toBe(false)
    expect(properties["kilo-code.new.attention.sound"]?.default).toBe("default")
    expect(properties["kilo-code.new.attention.sound"]?.enum).toEqual(["default", "system", ...CustomSoundIDs])
    expect(properties["kilo-code.new.attention.soundDirectory"]?.scope).toBe("machine")
    expect(properties["kilo-code.new.attention.soundMap"]?.scope).toBe("machine")
    expect(properties["kilo-code.new.attention.soundMap"]?.default).toEqual({})
    expect(Object.keys(properties["kilo-code.new.attention.soundMap"]?.properties ?? {})).toEqual([...SoundTriggers])
    expect(properties["kilo-code.new.attention.soundSources"]?.scope).toBeUndefined()
    expect(properties["kilo-code.new.attention.soundSources"]?.default).toEqual(["agent", "tasks", "terminal"])
    expect(properties["kilo-code.new.attention.soundSources"]?.items?.enum).toEqual(["agent", "tasks", "terminal"])
    expect(properties["kilo-code.new.sounds.agentEnabled"]).toBeUndefined()
    expect(properties["kilo-code.new.sounds.permissionsEnabled"]).toBeUndefined()
    expect(properties["kilo-code.new.sounds.errorsEnabled"]).toBeUndefined()
  })

  it("resolves global sound choices safely", () => {
    expect(resolveSoundID("default")).toBe("default")
    expect(resolveSoundID("system")).toBe("system")
    expect(resolveSoundID("alert-04")).toBe("alert-04")
    expect(resolveSoundID("unknown")).toBe("default")
  })

  it("packages every selectable bundled sound", async () => {
    const exists = await Promise.all(
      CustomSoundIDs.map((name) => Bun.file(new URL(`../../audio-wav/${name}.wav`, import.meta.url)).exists()),
    )
    expect(exists.every(Boolean)).toBe(true)
  })
})
