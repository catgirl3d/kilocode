import { describe, expect, test } from "bun:test"
import { KiloSubagentChoice } from "../../../src/kilocode/session/subagent-choice"

const choice = { providerID: "openai", modelID: "gpt-5" }

describe("KiloSubagentChoice.read", () => {
  test("reads a stored choice", () => {
    expect(KiloSubagentChoice.read({ "kilo.subagent": choice })).toEqual(choice)
  })

  test("returns only the two ids", () => {
    expect(KiloSubagentChoice.read({ "kilo.subagent": { ...choice, extra: "x" } })).toEqual(choice)
  })

  test("reads nothing from absent metadata", () => {
    expect(KiloSubagentChoice.read(undefined)).toBeUndefined()
    expect(KiloSubagentChoice.read(null)).toBeUndefined()
    expect(KiloSubagentChoice.read({})).toBeUndefined()
  })

  test("treats an invalid stored value as no choice", () => {
    for (const value of [
      "openai/gpt-5",
      42,
      null,
      [],
      {},
      { providerID: "openai" },
      { modelID: "gpt-5" },
      { providerID: "", modelID: "gpt-5" },
      { providerID: "openai", modelID: "" },
      { providerID: 1, modelID: "gpt-5" },
      { providerID: "openai", modelID: {} },
    ]) {
      expect(KiloSubagentChoice.read({ "kilo.subagent": value })).toBeUndefined()
    }
  })
})

describe("KiloSubagentChoice.apply", () => {
  test("sets the choice on empty metadata", () => {
    expect(KiloSubagentChoice.apply(undefined, choice)).toEqual({ "kilo.subagent": choice })
    expect(KiloSubagentChoice.apply(null, choice)).toEqual({ "kilo.subagent": choice })
    expect(KiloSubagentChoice.apply({}, choice)).toEqual({ "kilo.subagent": choice })
  })

  test("replaces a different stored choice", () => {
    const next = { providerID: "anthropic", modelID: "sonnet" }
    expect(KiloSubagentChoice.apply({ "kilo.subagent": choice }, next)).toEqual({ "kilo.subagent": next })
  })

  test("replaces an invalid stored value", () => {
    expect(KiloSubagentChoice.apply({ "kilo.subagent": "bad" }, choice)).toEqual({ "kilo.subagent": choice })
  })

  test("changes nothing when the stored value is equal", () => {
    expect(KiloSubagentChoice.apply({ "kilo.subagent": choice }, { ...choice })).toBeUndefined()
  })

  test("null removes the choice", () => {
    expect(KiloSubagentChoice.apply({ "kilo.subagent": choice }, null)).toEqual({})
  })

  test("null on an absent choice changes nothing", () => {
    expect(KiloSubagentChoice.apply(undefined, null)).toBeUndefined()
    expect(KiloSubagentChoice.apply(null, null)).toBeUndefined()
    expect(KiloSubagentChoice.apply({}, null)).toBeUndefined()
    expect(KiloSubagentChoice.apply({ other: 1 }, null)).toBeUndefined()
  })

  test("null removes an invalid stored value", () => {
    expect(KiloSubagentChoice.apply({ "kilo.subagent": "bad" }, null)).toEqual({})
  })

  test("keeps every other key", () => {
    const goal = { text: "ship it", status: "active", active: true }
    const base = { "kilo.goal": goal, "kilo.task.pin": { variant: "high" }, orgId: "org" }
    expect(KiloSubagentChoice.apply(base, choice)).toEqual({ ...base, "kilo.subagent": choice })
    expect(KiloSubagentChoice.apply({ ...base, "kilo.subagent": choice }, null)).toEqual(base)
  })

  test("never mutates its input", () => {
    const goal = { text: "ship it", status: "active", active: true }
    const set = { "kilo.goal": goal }
    const stored = { "kilo.goal": goal, "kilo.subagent": choice }
    const setCopy = structuredClone(set)
    const storedCopy = structuredClone(stored)

    const added = KiloSubagentChoice.apply(set, choice)
    const removed = KiloSubagentChoice.apply(stored, null)

    expect(set).toEqual(setCopy)
    expect(stored).toEqual(storedCopy)
    expect(added).not.toBe(set)
    expect(removed).not.toBe(stored)
  })

  test("copies the value instead of aliasing the caller's object", () => {
    const value = { providerID: "openai", modelID: "gpt-5" }
    const next = KiloSubagentChoice.apply({}, value)
    value.modelID = "changed"
    expect(KiloSubagentChoice.read(next)).toEqual(choice)
  })
})
