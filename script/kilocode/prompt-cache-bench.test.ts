import { describe, expect, test } from "bun:test"
import {
  breakSegment,
  compareExit,
  longestCommonPrefix,
  offlineExit,
  requiredLabels,
  sessionKey,
  usage,
  validLabel,
  type BenchExitInput,
} from "./prompt-cache-bench"

describe("prompt cache bench helpers", () => {
  test("counts a UTF-8 common prefix in bytes", () => {
    const encoder = new TextEncoder()
    const left = encoder.encode("αsame")
    const right = encoder.encode("αsame-tail")

    expect(longestCommonPrefix(left, right)).toBe(left.byteLength)
  })

  test("reports the first changed rendered segment", () => {
    const base = { system: "system", tools: "tools", messages: "messages" }

    expect(breakSegment(base, { ...base, system: "changed" })).toBe("system")
    expect(breakSegment(base, { ...base, tools: "changed" })).toBe("tools")
    expect(breakSegment(base, { ...base, messages: "changed" })).toBe("messages")
    expect(breakSegment(base, base)).toBeUndefined()
  })

  test("skips memory only when deriving a session key", () => {
    expect(
      sessionKey({
        messages: [
          { role: "system", content: "system" },
          {
            role: "user",
            content: [
              { type: "text", text: "<kilo_memory>\nprivate-looking synthetic fact\n</kilo_memory>\n\n" },
              { type: "text", text: "A1 first turn" },
            ],
          },
        ],
      }),
    ).toBe("A1 first turn")
  })

  test("returns one only for a complete offline report", () => {
    const good: BenchExitInput = {
      complete: true,
      required: requiredLabels.map((label) => ({ label, observed: 1, minimum: 1 })),
      pairs: [{ previousFullyReused: true }],
      cross: { system: true, tools: true },
      memoryChanged: true,
    }

    expect(offlineExit(good)).toBe(0)
    expect(offlineExit({ ...good, complete: false })).toBe(1)
    expect(offlineExit({ ...good, pairs: [{ previousFullyReused: false }] })).toBe(1)
    expect(offlineExit({ ...good, cross: { system: false, tools: true } })).toBe(1)
    expect(offlineExit({ ...good, required: [{ label: "A1", observed: 0, minimum: 1 }] })).toBe(1)
    expect(offlineExit({ ...good, required: good.required.slice(1) })).toBe(1)
    expect(offlineExit({ ...good, memoryChanged: false })).toBe(1)
    expect(
      offlineExit({
        ...good,
        pairs: [{ previousFullyReused: false, sameSession: false }],
      }),
    ).toBe(0)
  })

  test("reads real usage fields from step-finish parts", () => {
    expect(
      usage(
        [
          {
            parts: [
              { type: "step-finish", tokens: { input: 42, cache: { read: 31 } } },
              { type: "step-finish", tokens: { input: 8, cache: { read: 5 } } },
            ],
          },
        ],
        0,
      ),
    ).toEqual({ requests: 2, input: 50, cacheRead: 36 })
  })

  test("accepts only safe output labels", () => {
    expect(validLabel("base-2026.12")).toBe(true)
    expect(validLabel("../outside")).toBe(false)
    expect(validLabel("base/head")).toBe(false)
    expect(validLabel(".")).toBe(false)
    expect(validLabel("CON")).toBe(false)
  })

  test("does not treat an expected B1 cold-start drop as a regression", () => {
    const base: BenchExitInput = {
      complete: true,
      required: requiredLabels.map((label) => ({ label, observed: 1, minimum: 1 })),
      pairs: [{ label: "B1", previousFullyReused: false, sameSession: false, shared_pct: 100 }],
      cross: { system: true, tools: true },
      memoryChanged: true,
    }
    const head = { ...base, pairs: [{ ...base.pairs[0], shared_pct: 10 }] }

    expect(compareExit(base, head)).toBe(0)
    expect(compareExit(base, { ...head, pairs: [{ ...head.pairs[0], sameSession: true }] })).toBe(1)
  })
})
