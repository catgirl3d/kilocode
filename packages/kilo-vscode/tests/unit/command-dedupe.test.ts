import { describe, expect, it } from "bun:test"
import { CueGuard } from "../../src/services/attention/vscode-commands"
import type { SoundSource, SoundTrigger } from "../../src/services/attention/audio-hooks"

type Call = { trigger: SoundTrigger; source: SoundSource }

function setup(allow: (source: SoundSource) => boolean = () => true) {
  const calls: Call[] = []
  const guard = new CueGuard((trigger, source) => {
    calls.push({ trigger, source })
    return allow(source)
  })
  return { calls, guard }
}

describe("CueGuard", () => {
  it("plays the task first and suppresses the terminal duplicate", () => {
    const { calls, guard } = setup()
    expect(guard.fire("deployStart", "tasks", "pnpm run deploy", "start")).toBe(true)
    expect(guard.fire("deployStart", "terminal", "pnpm run deploy", "start")).toBe(false)
    expect(calls).toEqual([{ trigger: "deployStart", source: "tasks" }])
  })

  it("plays the terminal first and suppresses the task duplicate", () => {
    const { calls, guard } = setup()
    expect(guard.fire("deployStart", "terminal", "pnpm run deploy", "start")).toBe(true)
    expect(guard.fire("deployStart", "tasks", "pnpm run deploy", "start")).toBe(false)
    expect(calls).toEqual([{ trigger: "deployStart", source: "terminal" }])
  })

  it("dedupes completion in both orders", () => {
    const first = setup()
    expect(first.guard.fire("deployComplete", "tasks", "pnpm run deploy", "end")).toBe(true)
    expect(first.guard.fire("deployComplete", "terminal", "pnpm run deploy", "end")).toBe(false)

    const second = setup()
    expect(second.guard.fire("deployComplete", "terminal", "pnpm run deploy", "end")).toBe(true)
    expect(second.guard.fire("deployComplete", "tasks", "pnpm run deploy", "end")).toBe(false)
  })

  it("does not claim a command when the source rejects the cue", () => {
    const calls: SoundSource[] = []
    const guard = new CueGuard((_trigger, source) => {
      calls.push(source)
      return source === "terminal"
    })
    expect(guard.fire("deployStart", "tasks", "pnpm run deploy", "start")).toBe(false)
    expect(guard.fire("deployStart", "terminal", "pnpm run deploy", "start")).toBe(true)
    expect(calls).toEqual(["tasks", "terminal"])
    expect(guard.fire("deployStart", "tasks", "pnpm run deploy", "start")).toBe(false)
  })

  it("does not merge independent runs from the same source", () => {
    const tasks = setup()
    expect(tasks.guard.fire("buildSuccess", "tasks", "pnpm run build", "end")).toBe(true)
    expect(tasks.guard.fire("buildFailure", "tasks", "pnpm run build", "end")).toBe(true)
    expect(tasks.calls).toEqual([
      { trigger: "buildSuccess", source: "tasks" },
      { trigger: "buildFailure", source: "tasks" },
    ])

    const terminals = setup()
    expect(terminals.guard.fire("buildSuccess", "terminal", "pnpm run build", "end")).toBe(true)
    expect(terminals.guard.fire("buildFailure", "terminal", "pnpm run build", "end")).toBe(true)
    expect(terminals.calls).toEqual([
      { trigger: "buildSuccess", source: "terminal" },
      { trigger: "buildFailure", source: "terminal" },
    ])
  })

  it("keeps start and end independent and ignores different commands", () => {
    const { guard } = setup()
    expect(guard.fire("deployStart", "tasks", "cmd", "start")).toBe(true)
    expect(guard.fire("deployComplete", "terminal", "cmd", "end")).toBe(true)
    expect(guard.fire("deployStart", "terminal", "other", "start")).toBe(true)
  })
})
