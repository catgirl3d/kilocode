import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import os from "os"
import path from "path"
import { MemoryTwins } from "../src/capture/twins"
import { Memory } from "../src/memory"
import { MemoryOperations } from "../src/capture/operations"
import { MemorySchema } from "../src/schema"
import { MemoryShared } from "../src/recall/shared"
import { MemoryFiles } from "../src/storage/store"
import { MemoryLog } from "../src/effect/log"

type Entry = {
  file?: MemorySchema.Source
  section?: string
  key: string
  text: string
}

async function tmp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-memory-twins-"))
  return {
    root: path.join(dir, "memory"),
    async done() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

async function setup(entries: Entry[]) {
  const t = await tmp()
  await Memory.enable({ root: t.root })
  if (entries.length > 0) {
    await Memory.apply({
      root: t.root,
      ops: entries.map((item) => ({ action: "add" as const, ...item })),
    })
  }
  const items = (
    await Promise.all(
      MemorySchema.Sources.map(async (file) =>
        MemoryShared.source({ file, text: await MemoryFiles.readSource(t.root, file) }),
      ),
    )
  ).flat()
  return { ...t, state: await MemoryFiles.readState(t.root), items }
}

function runner(input: {
  pick?: string | Error
  decide?: string | Error | ((prompt: string, count: number) => string | Error)
}) {
  const calls: { system: string; prompt: string }[] = []
  let count = 0
  const run: Parameters<typeof MemoryTwins.resolve>[0]["run"] = async (call) => {
    calls.push(call)
    if (call.system === MemoryTwins.pickPrompt) {
      if (input.pick instanceof Error) throw input.pick
      return { text: input.pick ?? '{"matches":{}}', tokens: 3 }
    }
    const answer = typeof input.decide === "function" ? input.decide(call.prompt, count++) : input.decide
    if (answer instanceof Error) throw answer
    return { text: answer ?? '{"records":{},"action":"new"}', tokens: 5 }
  }
  return { calls, run }
}

function op(key: string, text: string): MemoryOperations.Add {
  return { action: "add", file: "project.md", section: "Facts", key, text }
}

async function resolve(input: {
  entries: Entry[]
  ops: MemoryOperations.Op[]
  pick?: string | Error
  decide?: string | Error | ((prompt: string, count: number) => string | Error)
  signal?: AbortSignal
}) {
  const store = await setup(input.entries)
  const model = runner({ pick: input.pick, decide: input.decide })
  try {
    return {
      result: await MemoryTwins.resolve({
        root: store.root,
        state: store.state,
        ops: structuredClone(input.ops),
        items: store.items,
        run: model.run,
        signal: input.signal,
      }),
      calls: model.calls,
      store,
    }
  } catch (error) {
    await store.done()
    throw error
  }
}

const twin = {
  file: "project.md" as const,
  section: "Facts",
  key: "nebula_deploy",
  text: "Deploy the nebula service through the staging gateway.",
}

describe("MemoryTwins", () => {
  test("does not call the model when there are no add operations", async () => {
    const store = await setup([twin])
    const model = runner({})
    const ops: MemoryOperations.Op[] = [{ action: "remove", query: "old_record" }]
    try {
      const result = await MemoryTwins.resolve({
        root: store.root,
        state: store.state,
        ops,
        items: store.items,
        run: model.run,
      })
      expect(result).toEqual({ ops, skipped: [], tokens: 0 })
      expect(model.calls).toHaveLength(0)
    } finally {
      await store.done()
    }
  })

  test("does not call the model for an exact-key upsert", async () => {
    const store = await setup([twin])
    const model = runner({})
    const ops: MemoryOperations.Op[] = [op(twin.key, "Updated nebula deployment detail.")]
    try {
      const result = await MemoryTwins.resolve({
        root: store.root,
        state: store.state,
        ops,
        items: store.items,
        run: model.run,
      })
      expect(result.ops).toEqual(ops)
      expect(result.skipped).toEqual([])
      expect(result.tokens).toBe(0)
      expect(model.calls).toHaveLength(0)
    } finally {
      await store.done()
    }
  })

  test("reports when the key list exceeds the pick budget", async () => {
    const store = await setup([twin])
    const model = runner({})
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    try {
      const result = await MemoryTwins.resolve({
        root: store.root,
        state: { ...store.state, limits: { ...store.state.limits, maxConsolidationInputBytes: 1 } },
        ops: [proposed],
        items: store.items,
        run: model.run,
      })

      expect(result).toHaveProperty("pick", { status: "budget", bytes: expect.any(Number), budget: 1 })
      expect(model.calls.map((item) => item.system)).not.toContain(MemoryTwins.pickPrompt)
    } finally {
      await store.done()
    }
  })

  test("does not report a pick when the call ran or the resolve was aborted", async () => {
    const store = await setup([twin])
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const model = runner({ pick: '{"matches":{}}' })
    try {
      const called = await MemoryTwins.resolve({
        root: store.root,
        state: store.state,
        ops: [proposed],
        items: store.items,
        run: model.run,
      })
      const controller = new AbortController()
      controller.abort()
      const aborted = await MemoryTwins.resolve({
        root: store.root,
        state: store.state,
        ops: [proposed],
        items: store.items,
        run: model.run,
        signal: controller.signal,
      })

      expect(called).not.toHaveProperty("pick")
      expect(aborted).not.toHaveProperty("pick")
    } finally {
      await store.done()
    }
  })

  test("does not report a budget pick when abort happens during decide", async () => {
    const store = await setup([twin])
    const controller = new AbortController()
    const model = runner({
      decide: () => {
        controller.abort()
        return '{"records":{},"action":"new"}'
      },
    })
    try {
      const result = await MemoryTwins.resolve({
        root: store.root,
        state: { ...store.state, limits: { ...store.state.limits, maxConsolidationInputBytes: 1 } },
        ops: [op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")],
        items: store.items,
        run: model.run,
        signal: controller.signal,
      })

      expect(result).not.toHaveProperty("pick")
    } finally {
      await store.done()
    }
  })

  test("drops a lexical twin when decide marks it same and skip", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [proposed],
      decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
    })
    try {
      expect(result.ops).toEqual([])
      expect(result.skipped).toEqual([
        {
          reason: "duplicate",
          text: proposed.text,
          duplicateOf: "project.md:Facts:nebula_deploy",
          file: "project.md",
          section: "Facts",
        },
      ])
      expect(calls.map((item) => item.system)).toEqual([MemoryTwins.pickPrompt, MemoryTwins.decidePrompt])
    } finally {
      await store.done()
    }
  })

  test("finds a lexical twin stored under a section with spaces", async () => {
    const spaced = { ...twin, section: "Workflow preferences" }
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const { result, store } = await resolve({
      entries: [spaced],
      ops: [proposed],
      decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
    })
    try {
      expect(result.ops).toEqual([])
      expect(result.skipped[0]?.duplicateOf).toBe("project.md:Workflow preferences:nebula_deploy")
    } finally {
      await store.done()
    }
  })

  test("rewrites a lexical twin with the decided merged value", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const value = "Deploy the nebula service through the staging gateway after validation."
    const { result, store } = await resolve({
      entries: [twin],
      ops: [proposed],
      decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "rewrite", key: twin.key, value }),
    })
    try {
      expect(result.ops).toEqual([op(twin.key, value)])
      expect(result.skipped).toEqual([])
    } finally {
      await store.done()
    }
  })

  test("rewrites to the lexical twin file and section", async () => {
    const stored = {
      ...twin,
      file: "environment.md" as const,
      section: "Commands",
      key: "nebula_command",
    }
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const value = "Deploy the nebula service through the staging gateway after validation."
    const { result, store } = await resolve({
      entries: [stored],
      ops: [proposed],
      decide: JSON.stringify({ records: { [stored.key]: "same" }, action: "rewrite", key: stored.key, value }),
    })
    try {
      expect(result.ops).toEqual([
        { action: "add", file: stored.file, section: stored.section, key: stored.key, text: value },
      ])
      expect(result.skipped).toEqual([])
    } finally {
      await store.done()
    }
  })

  test("keeps a proposal unchanged when decide returns new", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    try {
      const { result, calls, store } = await resolve({
        entries: [twin],
        ops: [proposed],
        decide: JSON.stringify({ records: { [twin.key]: "different" }, action: "new", key: twin.key }),
      })
      try {
        expect(result.ops).toEqual([proposed])
        expect(result.skipped).toEqual([])
        expect(calls.map((item) => item.system)).toEqual([MemoryTwins.pickPrompt, MemoryTwins.decidePrompt])
        expect(warnings).toEqual([])
      } finally {
        await store.done()
      }
    } finally {
      MemoryLog.setWarn(() => {})
    }
  })

  test("preserves mixed operation order while deduping candidates", async () => {
    const exact = op(twin.key, "Updated nebula deployment detail.")
    const first = op("nebula_deploy_skip", "The nebula service deploys through the staging gateway for checks.")
    const second = op("nebula_deploy_rewrite", "The nebula service deploys through the staging gateway after review.")
    const merged = "Deploy the nebula service through the staging gateway after validation."
    const remove: MemoryOperations.Remove = { action: "remove", query: "old_record" }
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [remove, exact, first, second],
      decide: (_prompt, count) =>
        count === 0
          ? JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key })
          : JSON.stringify({ records: { [twin.key]: "same" }, action: "rewrite", key: twin.key, value: merged }),
    })
    try {
      expect(result.ops).toEqual([remove, op(twin.key, merged)])
      expect(result.skipped).toEqual([
        {
          reason: "duplicate",
          text: first.text,
          duplicateOf: "project.md:Facts:nebula_deploy",
          file: "project.md",
          section: "Facts",
        },
      ])
      expect(calls.at(-2)?.prompt).toContain(first.key)
      expect(calls.at(-2)?.prompt).not.toContain(second.key)
      expect(calls.at(-1)?.prompt).toContain(second.key)
      expect(calls.at(-1)?.prompt).not.toContain(first.key)
    } finally {
      await store.done()
    }
  })

  test("keeps one operation at the first candidate position for two rewrites onto one twin", async () => {
    const first = op("nebula_deploy_first", "The nebula service deploys through the staging gateway.")
    const second = op("nebula_deploy_second", "The nebula service deploys through the staging gateway.")
    const keep: MemoryOperations.Op = { action: "remove", query: "unrelated" }
    const firstValue = "Deploy the nebula service through the staging gateway after validation."
    const secondValue = "Deploy the nebula service through the staging gateway after validation and review."
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [first, keep, second],
      decide: (_prompt, count) =>
        JSON.stringify({
          records: { [twin.key]: "same" },
          action: "rewrite",
          key: twin.key,
          value: count === 0 ? firstValue : secondValue,
        }),
    })
    try {
      expect(result.ops).toEqual([op(twin.key, secondValue), keep])
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(2)
    } finally {
      await store.done()
    }
  })

  test("uses the exact-key upsert slot before rewriting the same twin", async () => {
    const upsert = op(twin.key, "Typed upsert value replaces the old nebula deployment detail.")
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const keep: MemoryOperations.Op = { action: "remove", query: "unrelated" }
    const merged = "Deploy the nebula service through the staging gateway after validation."
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [upsert, keep, proposed],
      decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "rewrite", key: twin.key, value: merged }),
    })
    try {
      expect(result.ops).toEqual([op(twin.key, merged), keep])
      expect(calls.at(-1)?.prompt).toContain(`${twin.key} :: ${upsert.text}`)
      expect(calls.at(-1)?.prompt).not.toContain(`${twin.key} :: ${twin.text}`)
    } finally {
      await store.done()
    }
  })

  test("keeps rewrites onto a noncanonical raw key unchanged while allowing skip", async () => {
    const store = await setup([])
    await MemoryFiles.writeSource(
      store.root,
      "project.md",
      "## Facts\n- Deploy Target :: Deploy the service through the staging gateway.\n",
    )
    const items = MemoryShared.source({
      file: "project.md",
      text: await MemoryFiles.readSource(store.root, "project.md"),
    })
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const second = op("nebula_deploy_followup", "The nebula service deploys through the staging gateway after review.")
    const pick = JSON.stringify({ matches: { [proposed.key]: ["Deploy Target"], [second.key]: ["Deploy Target"] } })
    const rewrite = runner({
      pick,
      decide: (_prompt, count) =>
        count === 0
          ? JSON.stringify({
              records: { "Deploy Target": "same" },
              action: "rewrite",
              key: "Deploy Target",
              value: "Deploy the service through the staging gateway after validation.",
            })
          : JSON.stringify({ records: { "Deploy Target": "same" }, action: "skip", key: "Deploy Target" }),
    })
    const skipped = runner({
      pick,
      decide: JSON.stringify({ records: { "Deploy Target": "same" }, action: "skip", key: "Deploy Target" }),
    })
    try {
      const rewritten = await MemoryTwins.resolve({
        root: store.root,
        state: store.state,
        ops: [proposed, second],
        items,
        run: rewrite.run,
      })
      const dropped = await MemoryTwins.resolve({
        root: store.root,
        state: store.state,
        ops: [proposed],
        items,
        run: skipped.run,
      })
      expect(rewritten.ops).toEqual([proposed])
      expect(rewrite.calls.at(-1)?.prompt).toContain("Deploy Target :: Deploy the service through the staging gateway.")
      expect(rewrite.calls.at(-1)?.prompt).not.toContain("after validation")
      expect(rewrite.calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(2)
      expect(dropped.ops).toEqual([])
      expect(dropped.skipped[0]?.duplicateOf).toBe("project.md:Facts:Deploy Target")
    } finally {
      await store.done()
    }
  })

  test("keeps a blank rewrite unchanged before processing the next candidate", async () => {
    const proposed = op("nebula_deploy_first", "The nebula service deploys through the staging gateway.")
    const second = op("nebula_deploy_second", "The nebula service deploys through the staging gateway.")
    const merged = "Deploy the nebula service through the staging gateway after validation."
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [proposed, second],
      decide: (_prompt, count) =>
        count === 0
          ? JSON.stringify({ records: { [twin.key]: "same" }, action: "rewrite", key: twin.key, value: "   " })
          : JSON.stringify({ records: { [twin.key]: "same" }, action: "rewrite", key: twin.key, value: merged }),
    })
    try {
      expect(result.ops).toEqual([proposed, op(twin.key, merged)])
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(2)
      expect(calls.at(-1)?.prompt).toContain(`${twin.key} :: ${twin.text}`)
    } finally {
      await store.done()
    }
  })

  test("does no search or model work when memory has no records", async () => {
    const store = await setup([])
    const model = runner({})
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    try {
      const result = await MemoryTwins.resolve({
        root: "\0",
        state: store.state,
        ops: [proposed],
        items: store.items,
        run: model.run,
      })
      expect(result).toEqual({ ops: [proposed], skipped: [], tokens: 0 })
      expect(model.calls).toHaveLength(0)
      expect(warnings).toEqual([])
    } finally {
      MemoryLog.setWarn(() => {})
      await store.done()
    }
  })

  test("keeps a proposal when the decided key is not in the union", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [proposed],
      decide: JSON.stringify({ records: { missing_key: "same" }, action: "skip", key: "missing_key" }),
    })
    try {
      expect(result.ops).toEqual([proposed])
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(1)
    } finally {
      await store.done()
    }
  })

  test("keeps a proposal when the twin is judged related", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [proposed],
      decide: JSON.stringify({ records: { [twin.key]: "related" }, action: "skip", key: twin.key }),
    })
    try {
      expect(result.ops).toEqual([proposed])
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(1)
    } finally {
      await store.done()
    }
  })

  test("keeps a proposal when another memory record shares the decided key", async () => {
    const target = { ...twin, text: "Nebula service uses staging gateway." }
    const second = { ...target, section: "Decisions", text: "Nebula service uses staging gateway after review." }
    const proposed = op("nebula_rule", "Nebula service uses staging gateway.")
    const entries = [target, second]
    const { result, calls, store } = await resolve({
      entries,
      ops: [proposed],
      pick: JSON.stringify({ matches: { [proposed.key]: [target.key] } }),
      decide: JSON.stringify({
        records: { [target.key]: "same" },
        action: "rewrite",
        key: target.key,
        value: "Nebula service uses staging gateway after validation.",
      }),
    })
    try {
      expect(store.items.filter((item) => item.key === target.key)).toHaveLength(2)
      expect(result.ops).toEqual([proposed])
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(1)
      const prompt = calls.find((item) => item.system === MemoryTwins.decidePrompt)?.prompt
      expect(prompt).toContain(`- ${target.key} :: ${target.text}`)
      expect(prompt).toContain(`- ${second.key} :: ${second.text}`)
    } finally {
      await store.done()
    }
  })

  test("skips a proposal when two union records share the decided key", async () => {
    const target = { ...twin, text: "Nebula service uses staging gateway." }
    const second = { ...target, section: "Decisions", text: "Nebula service uses staging gateway after review." }
    const proposed = op("nebula_rule", "Nebula service uses staging gateway.")
    const { result, calls, store } = await resolve({
      entries: [target, second],
      ops: [proposed],
      pick: JSON.stringify({ matches: { [proposed.key]: [target.key] } }),
      decide: JSON.stringify({ records: { [target.key]: "same" }, action: "skip", key: target.key }),
    })
    try {
      const prompt = calls.find((item) => item.system === MemoryTwins.decidePrompt)?.prompt ?? ""
      expect(prompt).toContain(`- ${target.key} :: ${target.text}`)
      expect(prompt).toContain(`- ${second.key} :: ${second.text}`)
      const first = prompt.indexOf(target.text) < prompt.indexOf(second.text) ? target : second
      expect(result.ops).toEqual([])
      expect(result.skipped[0]?.duplicateOf).toBe(`${first.file}:${first.section}:${first.key}`)
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(1)
    } finally {
      await store.done()
    }
  })

  test("keeps a proposal when a related twin is offered as a rewrite target", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [proposed],
      decide: JSON.stringify({
        records: { [twin.key]: "related" },
        action: "rewrite",
        key: twin.key,
        value: "A different nebula deployment rule.",
      }),
    })
    try {
      expect(result.ops).toEqual([proposed])
      expect(result.skipped).toEqual([])
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(1)
    } finally {
      await store.done()
    }
  })

  test("keeps a proposal when a rewrite target exists outside the decision union", async () => {
    const outside = { ...twin, key: "cobalt_storage", text: "The cobalt process uses local storage." }
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const { result, calls, store } = await resolve({
      entries: [twin, outside],
      ops: [proposed],
      pick: '{"matches":{}}',
      decide: JSON.stringify({
        records: { [outside.key]: "same" },
        action: "rewrite",
        key: outside.key,
        value: "The cobalt process uses managed storage.",
      }),
    })
    try {
      expect(result.ops).toEqual([proposed])
      expect(result.skipped).toEqual([])
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(1)
      expect(calls.at(-1)?.prompt).toContain(`${twin.key} :: ${twin.text}`)
      expect(calls.at(-1)?.prompt).not.toContain(outside.key)
    } finally {
      await store.done()
    }
  })

  test("keeps a proposal when the rewrite exceeds 800 characters", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    try {
      const { result, calls, store } = await resolve({
        entries: [twin],
        ops: [proposed],
        decide: JSON.stringify({
          records: { [twin.key]: "same" },
          action: "rewrite",
          key: twin.key,
          value: "x".repeat(801),
        }),
      })
      try {
        expect(result.ops).toEqual([proposed])
        expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(1)
        expect(warnings).toEqual([
          {
            message: "memory dedupe call failed",
            meta: { step: "decide", reason: "merged value over 800 characters" },
          },
        ])
      } finally {
        await store.done()
      }
    } finally {
      MemoryLog.setWarn(() => {})
    }
  })

  test("accepts a rewrite value of exactly 800 characters", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const value = "x".repeat(800)
    const { result, store } = await resolve({
      entries: [twin],
      ops: [proposed],
      decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "rewrite", key: twin.key, value }),
    })
    try {
      expect(result.ops).toEqual([op(twin.key, value)])
      expect(result.skipped).toEqual([])
    } finally {
      await store.done()
    }
  })

  test("keeps lexical results when pick fails, and keeps proposals when decide fails or JSON is invalid", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    const stores: { done: () => Promise<void> }[] = []
    try {
      const picked = await resolve({
        entries: [twin],
        ops: [proposed],
        pick: new Error("pick failed"),
        decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
      })
      stores.push(picked.store)
      const decided = await resolve({ entries: [twin], ops: [proposed], decide: new Error("decide failed") })
      stores.push(decided.store)
      const invalid = await resolve({ entries: [twin], ops: [proposed], decide: "not json" })
      stores.push(invalid.store)
      expect(picked.result.ops).toEqual([])
      expect(picked.result.skipped[0]?.duplicateOf).toBe("project.md:Facts:nebula_deploy")
      expect(decided.result.ops).toEqual([proposed])
      expect(invalid.result.ops).toEqual([proposed])
      expect(warnings).toEqual([
        { message: "memory dedupe call failed", meta: { step: "pick", reason: "pick failed" } },
        { message: "memory dedupe call failed", meta: { step: "decide", reason: "decide failed" } },
        { message: "memory dedupe call failed", meta: { step: "decide", reason: "invalid JSON" } },
      ])
    } finally {
      MemoryLog.setWarn(() => {})
      for (const store of stores) await store.done()
    }
  })

  test("logs an unparsable pick response only once", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    try {
      const { result, store } = await resolve({
        entries: [twin],
        ops: [proposed],
        pick: "{bad}",
        decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
      })
      try {
        expect(result.ops).toEqual([])
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toMatchObject({ message: "memory dedupe call failed", meta: { step: "pick" } })
      } finally {
        await store.done()
      }
    } finally {
      MemoryLog.setWarn(() => {})
    }
  })

  test("logs lexical search failures with the search step", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    const store = await setup([twin])
    const model = runner({
      pick: JSON.stringify({ matches: { [proposed.key]: [twin.key] } }),
      decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
    })
    try {
      const result = await MemoryTwins.resolve({
        root: "\0",
        state: store.state,
        ops: [proposed],
        items: store.items,
        run: model.run,
      })
      expect(result.ops).toEqual([])
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toMatchObject({ message: "memory dedupe call failed", meta: { step: "search" } })
      expect(warnings[0]?.meta?.reason).toEqual(expect.any(String))
    } finally {
      MemoryLog.setWarn(() => {})
      await store.done()
    }
  })

  test("ignores malformed pick matches, keeps lexical decisions, and logs pick warnings", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const outside = { ...twin, key: "cobalt_storage", text: "The cobalt process uses local storage." }
    const shapes = [`{"matches":{"${proposed.key}":"${outside.key}"}}`, '{"matches":[]}']
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    try {
      for (const pick of shapes) {
        const resolved = await resolve({
          entries: [twin, outside],
          ops: [proposed],
          pick,
          decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
        })
        try {
          expect(resolved.result.ops).toEqual([])
          expect(resolved.result.skipped[0]?.duplicateOf).toBe("project.md:Facts:nebula_deploy")
          expect(resolved.calls.map((item) => item.system)).toEqual([MemoryTwins.pickPrompt, MemoryTwins.decidePrompt])
          expect(resolved.calls.at(-1)?.prompt).toContain(`${twin.key} :: ${twin.text}`)
          expect(resolved.calls.at(-1)?.prompt).not.toContain(outside.key)
        } finally {
          await resolved.store.done()
        }
      }
      expect(warnings).toEqual([
        { message: "memory dedupe call failed", meta: { step: "pick", reason: "invalid response shape" } },
        { message: "memory dedupe call failed", meta: { step: "pick", reason: "invalid response shape" } },
      ])
    } finally {
      MemoryLog.setWarn(() => {})
    }
  })

  test("keeps proposals and logs malformed decide responses", async () => {
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    const responses = [
      JSON.stringify({ records: { [twin.key]: "same" }, action: 42, key: twin.key }),
      JSON.stringify({ records: { [twin.key]: "same" }, action: "rewrite", key: twin.key, value: 42 }),
    ]
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    try {
      for (const decide of responses) {
        const resolved = await resolve({ entries: [twin], ops: [proposed], decide })
        try {
          expect(resolved.result.ops).toEqual([proposed])
          expect(resolved.result.skipped).toEqual([])
        } finally {
          await resolved.store.done()
        }
      }
      expect(warnings).toEqual([
        { message: "memory dedupe call failed", meta: { step: "decide", reason: "invalid response shape" } },
        { message: "memory dedupe call failed", meta: { step: "decide", reason: "invalid response shape" } },
      ])
    } finally {
      MemoryLog.setWarn(() => {})
    }
  })

  test("continues with later candidates after a failed decision", async () => {
    const first = op("nebula_deploy_first", "The nebula service deploys through the staging gateway.")
    const second = op("nebula_deploy_second", "The nebula service deploys through the staging gateway.")
    const warnings: { message: string; meta?: Record<string, unknown> }[] = []
    MemoryLog.setWarn((message, meta) => warnings.push({ message, meta }))
    const stores: { done: () => Promise<void> }[] = []
    try {
      const resolved = await resolve({
        entries: [twin],
        ops: [first, second],
        decide: (_prompt, count) =>
          count === 0
            ? new Error("first decision failed")
            : JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
      })
      stores.push(resolved.store)
      expect(resolved.result.ops).toEqual([first])
      expect(resolved.result.skipped).toEqual([
        {
          reason: "duplicate",
          text: second.text,
          duplicateOf: "project.md:Facts:nebula_deploy",
          file: "project.md",
          section: "Facts",
        },
      ])
      expect(resolved.calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(2)
      expect(warnings).toEqual([
        { message: "memory dedupe call failed", meta: { step: "decide", reason: "first decision failed" } },
      ])
    } finally {
      MemoryLog.setWarn(() => {})
      for (const store of stores) await store.done()
    }
  })

  test("includes a twin selected only by the key-pick call in the decision prompt", async () => {
    const proposed = op("zyxq_rule", "Qzxv records lavender orbit protocol.")
    const picked = JSON.stringify({ matches: { [proposed.key]: [twin.key] } })
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [proposed],
      pick: picked,
      decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
    })
    try {
      expect(result.ops).toEqual([])
      expect(calls.map((item) => item.system)).toEqual([MemoryTwins.pickPrompt, MemoryTwins.decidePrompt])
      expect(calls.at(-1)?.prompt).toContain(`${twin.key} :: ${twin.text}`)
    } finally {
      await store.done()
    }
  })

  test("does not decide when key pick returns no matches", async () => {
    const proposed = op("zyxq_rule", "Qzxv records lavender orbit protocol.")
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [proposed],
      pick: JSON.stringify({ matches: { [proposed.key]: [] } }),
      decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
    })
    try {
      expect(calls.map((item) => item.system)).toEqual([MemoryTwins.pickPrompt])
      expect(result.ops).toEqual([proposed])
    } finally {
      await store.done()
    }
  })

  test("limits picked records to the first three keys", async () => {
    const entries = [
      twin,
      { ...twin, key: "cobalt_storage", text: "Cobalt stores files on local disk." },
      { ...twin, key: "quartz_build", text: "Quartz builds run in the hosted worker." },
      { ...twin, key: "silver_cache", text: "Silver cache entries expire after one hour." },
      { ...twin, key: "violet_queue", text: "Violet queue jobs run in order." },
    ]
    const proposed = op("amber_rule", "Amber records use a separate storage policy.")
    const { result, calls, store } = await resolve({
      entries,
      ops: [proposed],
      pick: JSON.stringify({
        matches: { [proposed.key]: ["cobalt_storage", "quartz_build", "silver_cache", "violet_queue"] },
      }),
      decide: JSON.stringify({ records: { ["cobalt_storage"]: "different" }, action: "new", key: "cobalt_storage" }),
    })
    try {
      const prompt = calls.at(-1)?.prompt ?? ""
      expect(result.ops).toEqual([proposed])
      expect(calls.at(-1)?.system).toBe(MemoryTwins.decidePrompt)
      expect(prompt).toContain("cobalt_storage")
      expect(prompt).toContain("quartz_build")
      expect(prompt).toContain("silver_cache")
      expect(prompt).not.toContain("violet_queue")
    } finally {
      await store.done()
    }
  })

  test("lists lexical records before records selected by key pick", async () => {
    const picked = { ...twin, key: "cobalt_storage", text: "Cobalt stores files on local disk." }
    const proposed = op("nebula_rule", "The nebula service deploys through the staging gateway.")
    const { result, calls, store } = await resolve({
      entries: [twin, picked],
      ops: [proposed],
      pick: JSON.stringify({ matches: { [proposed.key]: [picked.key] } }),
      decide: JSON.stringify({ records: { [twin.key]: "different" }, action: "new", key: twin.key }),
    })
    try {
      const prompt = calls.at(-1)?.prompt ?? ""
      expect(calls.at(-1)?.system).toBe(MemoryTwins.decidePrompt)
      expect(result.ops).toEqual([proposed])
      expect(prompt.indexOf(twin.key)).toBeGreaterThanOrEqual(0)
      expect(prompt.indexOf(twin.key)).toBeLessThan(prompt.indexOf(picked.key))
    } finally {
      await store.done()
    }
  })

  test("uses proposal text in lexical search when its key has no shared term", async () => {
    const proposed = op("cobalt_rule", "The nebula service deploys through the staging gateway.")
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [proposed],
      pick: JSON.stringify({ matches: { [proposed.key]: [] } }),
      decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
    })
    try {
      expect(result.ops).toEqual([])
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(1)
    } finally {
      await store.done()
    }
  })

  test("shows the first merged value to the next decision for two proposals onto one twin", async () => {
    const first = op("nebula_deploy_first", "The nebula service deploys through the staging gateway.")
    const second = op("nebula_deploy_second", "The nebula service deploys through the staging gateway.")
    const merged = "Deploy the nebula service through the staging gateway after validation."
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [first, second],
      decide: (_prompt, count) =>
        count === 0
          ? JSON.stringify({ records: { [twin.key]: "same" }, action: "rewrite", key: twin.key, value: merged })
          : JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
    })
    try {
      expect(result.ops).toEqual([op(twin.key, merged)])
      expect(result.skipped[0]?.duplicateOf).toBe("project.md:Facts:nebula_deploy")
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(2)
      expect(calls.at(-1)?.prompt).toContain(`${twin.key} :: ${merged}`)
    } finally {
      await store.done()
    }
  })

  test("keeps later candidates unchanged when aborted between decisions", async () => {
    const first = op("nebula_deploy_first", "The nebula service deploys through the staging gateway.")
    const second = op("nebula_deploy_second", "The nebula service deploys through the staging gateway.")
    const merged = "Deploy the nebula service through the staging gateway after validation."
    const controller = new AbortController()
    const { result, calls, store } = await resolve({
      entries: [twin],
      ops: [first, second],
      signal: controller.signal,
      decide: () => {
        controller.abort()
        return JSON.stringify({ records: { [twin.key]: "same" }, action: "rewrite", key: twin.key, value: merged })
      },
    })
    try {
      expect(result.ops).toEqual([op(twin.key, merged), second])
      expect(result.skipped).toEqual([])
      expect(calls.filter((item) => item.system === MemoryTwins.decidePrompt)).toHaveLength(1)
    } finally {
      await store.done()
    }
  })

  test("skips key pick when its input budget is exceeded but still makes lexical decisions", async () => {
    const store = await setup([twin])
    const model = runner({
      pick: new Error("pick should not run"),
      decide: JSON.stringify({ records: { [twin.key]: "same" }, action: "skip", key: twin.key }),
    })
    const state = {
      ...store.state,
      limits: { ...store.state.limits, maxConsolidationInputBytes: 1 },
    }
    const proposed = op("nebula_deploy_rule", "The nebula service deploys through the staging gateway.")
    try {
      const result = await MemoryTwins.resolve({
        root: store.root,
        state,
        ops: [proposed],
        items: store.items,
        run: model.run,
      })
      expect(result.ops).toEqual([])
      expect(result.skipped[0]?.duplicateOf).toBe("project.md:Facts:nebula_deploy")
      expect(model.calls.map((item) => item.system)).toEqual([MemoryTwins.decidePrompt])
    } finally {
      await store.done()
    }
  })

  test("does not call the model when the signal is already aborted", async () => {
    const store = await setup([twin])
    const model = runner({})
    const controller = new AbortController()
    controller.abort()
    const ops: MemoryOperations.Op[] = [
      op("nebula_deploy_rule", "The nebula service deploys through the staging gateway."),
    ]
    try {
      const result = await MemoryTwins.resolve({
        root: store.root,
        state: store.state,
        ops,
        items: store.items,
        run: model.run,
        signal: controller.signal,
      })
      expect(result).toEqual({ ops, skipped: [], tokens: 0 })
      expect(model.calls).toHaveLength(0)
    } finally {
      await store.done()
    }
  })
})
