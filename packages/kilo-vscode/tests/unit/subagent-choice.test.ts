import { describe, expect, it } from "bun:test"
import { sessionToWebview } from "../../src/kilo-provider-utils"
import { subagentChoice, subagentOf } from "../../src/kilo-provider/subagent-choice"

const choice = { providerID: "kilo", modelID: "next" }

function session(metadata?: Record<string, unknown>) {
  return {
    id: "ses_a",
    title: "A",
    time: { created: 1, updated: 2 },
    ...(metadata ? { metadata } : {}),
  } as Parameters<typeof sessionToWebview>[0]
}

describe("subagentOf", () => {
  it("reads a stored choice", () => {
    expect(subagentOf({ "kilo.subagent": choice })).toEqual(choice)
  })

  it("keeps only the two ids", () => {
    expect(subagentOf({ "kilo.subagent": { ...choice, extra: true } })).toEqual(choice)
  })

  it("is null without a usable choice", () => {
    expect(subagentOf(undefined)).toBeNull()
    expect(subagentOf(null)).toBeNull()
    expect(subagentOf({})).toBeNull()
    for (const value of [
      "kilo/next",
      7,
      null,
      [],
      {},
      { providerID: "kilo" },
      { modelID: "next" },
      { providerID: "", modelID: "next" },
      { providerID: "kilo", modelID: "" },
      { providerID: 1, modelID: "next" },
    ]) {
      expect(subagentOf({ "kilo.subagent": value })).toBeNull()
    }
  })
})

describe("subagentChoice", () => {
  it("passes a valid model through", () => {
    expect(subagentChoice(choice)).toEqual(choice)
  })

  it("keeps null as the reset", () => {
    expect(subagentChoice(null)).toBeNull()
  })

  it("leaves everything else untouched", () => {
    for (const value of [undefined, "kilo/next", 1, [], {}, { providerID: "kilo" }, { providerID: "", modelID: "x" }]) {
      expect(subagentChoice(value)).toBeUndefined()
    }
  })
})

describe("sessionToWebview subagent", () => {
  it("maps a valid kilo.subagent", () => {
    expect(sessionToWebview(session({ "kilo.subagent": choice })).subagent).toEqual(choice)
  })

  it("maps an invalid kilo.subagent to null", () => {
    expect(sessionToWebview(session({ "kilo.subagent": { providerID: "kilo" } })).subagent).toBeNull()
    expect(sessionToWebview(session({ "kilo.subagent": "kilo/next" })).subagent).toBeNull()
    expect(sessionToWebview(session({ "kilo.subagent": { providerID: "", modelID: "" } })).subagent).toBeNull()
  })

  it("maps an absent kilo.subagent to null so a removed choice clears the webview copy", () => {
    expect(sessionToWebview(session()).subagent).toBeNull()
    expect(sessionToWebview(session({ other: 1 })).subagent).toBeNull()
  })

  it("survives postMessage serialization as null", () => {
    const mapped = JSON.parse(JSON.stringify(sessionToWebview(session())))
    expect(mapped.subagent).toBeNull()
  })

  it("keeps the goal mapping next to it", () => {
    const mapped = sessionToWebview(
      session({ "kilo.subagent": choice, "kilo.goal": { text: "ship", active: true, status: "active" } }),
    )
    expect(mapped.subagent).toEqual(choice)
    expect(mapped.goal).toEqual({ text: "ship", active: true, status: "active" })
  })
})
