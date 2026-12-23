import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { KiloModePrefix } from "@/kilocode/session/mode-prefix"
import { Wakeup } from "@/kilocode/wakeup"
import { reply } from "../../lib/llm-server"
import { bodies, description, grows, it, last, list, names, server, setup, system, text } from "../lib/session-requests"

const ASK = "You are in Ask mode"
const PLAN = "# Native Plan Mode"

type Run = Effect.Success<ReturnType<typeof setup>>

/** Sends one message per mode and returns the request each of them made. */
const talk = Effect.fnUntraced(function* (run: Run, modes: string[]) {
  for (const mode of modes) {
    yield* run.llm.push(reply().text(`answer from ${mode}`).stop())
    yield* run.prompt.prompt({
      sessionID: run.session.id,
      agent: mode,
      parts: [{ type: "text", text: `question for ${mode}` }],
    })
  }
  const requests = bodies(yield* run.llm.hits)
  expect(requests).toHaveLength(modes.length)
  return requests
})

const same = (requests: Record<string, unknown>[]) => {
  for (const body of requests) {
    expect(body.tools).toEqual(requests[0].tools)
    expect(system(body)).toEqual(system(requests[0]))
  }
}

const count = (body: Record<string, unknown>, value: string) =>
  list(body).filter((item) => item.role === "user" && text(item).includes(value)).length

const calls = Effect.fnUntraced(function* (run: Run) {
  const messages = yield* run.sessions.messages({ sessionID: run.session.id })
  return messages.flatMap((message) =>
    message.parts.flatMap((part) => (part.type === "tool" ? [{ tool: part.tool, state: part.state }] : [])),
  )
})

it.instance(
  "keeps the request prefix when a chat moves through the built-in modes",
  Effect.gen(function* () {
    const run = yield* setup()
    const requests = yield* talk(run, ["code", "ask", "plan", "debug", "code"])
    same(requests)
    grows(requests)
    expect(text(system(requests[1]))).not.toContain(ASK)
    expect(text(last(requests[1]))).toContain(ASK)
    expect(text(last(requests[2]))).toContain(PLAN)
    expect(text(last(requests[3]))).toContain("systematic problem diagnosis")
  }),
  60_000,
)

it.instance(
  "keeps the request prefix between Plan messages and when Code implements the plan",
  Effect.gen(function* () {
    const run = yield* setup()
    const requests = yield* talk(run, ["plan", "plan", "code"])
    same(requests)
    grows(requests)
    expect(count(requests[1], PLAN)).toBe(2)
    expect(count(requests[2], PLAN)).toBe(2)
    expect(text(last(requests[2]))).toContain("changed from plan to code")
  }),
  60_000,
)

it.instance(
  "gives a chat that only asks the Ask prompt and tools until it reaches Code",
  Effect.gen(function* () {
    const run = yield* setup()
    const requests = yield* talk(run, ["ask", "ask", "code", "ask", "ask"])
    expect(text(system(requests[0]))).toContain(ASK)
    expect(names(requests[0])).not.toContain("write")
    for (const part of [requests.slice(0, 2), requests.slice(2)]) {
      same(part)
      grows(part)
    }
    expect(names(requests[2])).toContain("write")
    expect(count(requests[2], ASK)).toBe(0)
    expect(count(requests[4], ASK)).toBe(1)
  }),
  60_000,
)

it.instance(
  "refuses the tools a mode may not use before they run",
  Effect.gen(function* () {
    const run = yield* setup()
    const wake = yield* Wakeup.Service
    for (const mode of ["code", "ask"]) {
      yield* run.llm.push(
        reply().tool("schedule_wakeup", { prompt: `wake ${mode}`, delay: "2h" }),
        reply().text("done").stop(),
      )
      yield* run.prompt.prompt({ sessionID: run.session.id, agent: mode, parts: [{ type: "text", text: "later" }] })
    }
    expect((yield* wake.list({ sessionID: run.session.id })).map((item) => item.prompt)).toEqual(["wake code"])
    expect(yield* calls(run)).toMatchObject([
      { tool: "schedule_wakeup", state: { status: "completed" } },
      { tool: "schedule_wakeup", state: { status: "error", error: expect.stringContaining("not available in ask") } },
    ])
    const requests = bodies(yield* run.llm.hits)
    same(requests)
    grows(requests)
    expect(count(requests[3], ASK)).toBe(1)
  }),
  60_000,
)

it.instance(
  "keeps the request prefix when Ask has its own rules for servers, skills and subagents",
  Effect.gen(function* () {
    const run = yield* setup({
      permission: { "fixture_*": "allow" },
      mcp: { fixture: server() },
      agent: { ask: { permission: { "fixture_*": "deny", skill: "deny", task: "deny" } } },
    })
    yield* run.llm.push(
      reply().text("done").stop(),
      reply().tool("fixture_echo", { value: "ping" }),
      reply().text("done").stop(),
    )
    for (const mode of ["code", "ask"])
      yield* run.prompt.prompt({ sessionID: run.session.id, agent: mode, parts: [{ type: "text", text: "go" }] })
    const requests = bodies(yield* run.llm.hits)
    same(requests)
    grows(requests)
    expect(text(system(requests[1]))).toContain("Fixture server instructions.")
    expect(yield* calls(run)).toMatchObject([
      { tool: "fixture_echo", state: { status: "error", error: expect.stringContaining("not available in ask") } },
    ])
  }),
  60_000,
)

it.instance(
  "applies the rules of the current mode inside the tools it shares with Code",
  Effect.gen(function* () {
    const run = yield* setup({
      experimental: { code_mode: true },
      permission: { "fixture_*": "allow" },
      mcp: { fixture: server() },
      agent: { plan: { permission: { execute: "allow", fixture_echo: "deny", task: { general: "deny" } } } },
    })
    const echo = reply().tool("execute", { code: 'return await tools.fixture.echo({ value: "ping" })' })
    yield* run.llm.push(
      echo,
      reply().text("done").stop(),
      echo,
      reply().tool("task", { description: "Look around", prompt: "Look around", subagent_type: "general" }),
      reply().text("done").stop(),
    )
    for (const mode of ["code", "plan"])
      yield* run.prompt.prompt({ sessionID: run.session.id, agent: mode, parts: [{ type: "text", text: "go" }] })
    const requests = bodies(yield* run.llm.hits)
    // A subagent that started would send a request of its own.
    expect(requests).toHaveLength(5)
    same(requests)
    grows(requests)
    expect(description(requests[2], "task")).toContain("- general:")
    const [allowed, hidden, task] = yield* calls(run)
    expect(allowed).toMatchObject({ tool: "execute", state: { status: "completed", output: '{"value":"ping"}' } })
    expect(hidden).toMatchObject({
      tool: "execute",
      state: { status: "error", error: expect.stringContaining("Unknown tool 'fixture.echo'") },
    })
    expect(task).toMatchObject({
      tool: "task",
      state: { status: "error", error: expect.stringContaining("prevents you from using this specific tool call") },
    })
  }),
  60_000,
)

it.instance(
  "lets Plan save and finish its plan, and refuses plan_exit in Code",
  Effect.gen(function* () {
    // This client gets no follow-up question after plan_exit, so the run ends without a user.
    const client = process.env.KILO_CLIENT
    process.env.KILO_CLIENT = "acp"
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (client === undefined) delete process.env.KILO_CLIENT
        else process.env.KILO_CLIENT = client
      }),
    )
    const run = yield* setup()
    const file = ".kilo/plans/next.md"
    yield* run.llm.push(
      reply().tool("write", { filePath: `${run.instance.directory}/${file}`, content: "1. Do it" }),
      reply().tool("plan_exit", { path: file }),
      reply().text("done").stop(),
      reply().tool("plan_exit", { path: file }),
      reply().text("done").stop(),
    )
    for (const mode of ["plan", "code"])
      yield* run.prompt.prompt({ sessionID: run.session.id, agent: mode, parts: [{ type: "text", text: "go" }] })
    expect(yield* calls(run)).toMatchObject([
      { tool: "write", state: { status: "completed" } },
      { tool: "plan_exit", state: { status: "completed" } },
      { tool: "plan_exit", state: { status: "error", error: expect.stringContaining("not available in code") } },
    ])
    grows(bodies(yield* run.llm.hits))
  }),
  { git: true },
  60_000,
)

it.instance(
  "leaves the prompt and tools of a custom mode alone",
  Effect.gen(function* () {
    const run = yield* setup({
      agent: { reviewer: { mode: "primary", prompt: "Review only.", permission: { edit: "deny", bash: "deny" } } },
    })
    const [, custom] = yield* talk(run, ["code", "reviewer"])
    expect(text(system(custom))).toContain("Review only.")
    expect(names(custom)).not.toContain("write")
    expect(names(custom)).not.toContain("bash")
  }),
  60_000,
)

describe("KiloModePrefix.shared", () => {
  const code = { name: "code", native: true }
  const plan = { name: "plan", native: true }
  const ask = { name: "ask", native: true, prompt: "ask" }
  const modes = [code, plan, ask]

  test("follows the messages that are still visible", () => {
    expect(KiloModePrefix.shared({ current: ask, modes, used: ["code", "ask"] })).toBe(true)
    expect(KiloModePrefix.shared({ current: ask, modes, used: ["plan", "ask"] })).toBe(true)
    // After a compaction only the Ask part of the chat is left.
    expect(KiloModePrefix.shared({ current: ask, modes, used: ["ask"] })).toBe(false)
  })

  test("keeps a mode with a configured prompt on its own until Code was used", () => {
    const own = { ...plan, prompt: "my plan rules" }
    expect(KiloModePrefix.shared({ current: own, modes: [code, own, ask], used: ["plan"] })).toBe(false)
    expect(KiloModePrefix.shared({ current: ask, modes: [code, own, ask], used: ["plan", "ask"] })).toBe(false)
    expect(KiloModePrefix.shared({ current: own, modes: [code, own, ask], used: ["code", "plan"] })).toBe(true)
  })

  test("needs a built-in Code and a built-in current mode", () => {
    const custom = { name: "plan", native: false }
    expect(KiloModePrefix.shared({ current: custom, modes: [code, ask], used: ["code", "plan"] })).toBe(false)
    expect(KiloModePrefix.shared({ current: ask, modes: [ask], used: ["code", "ask"] })).toBe(false)
  })
})
