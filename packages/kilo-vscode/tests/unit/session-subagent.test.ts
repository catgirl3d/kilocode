import { describe, expect, it } from "bun:test"
import { createSessionSubagent, type SubagentPick } from "../../webview-ui/src/context/session-subagent"
import { fixture } from "../fixtures/run"

const x = { providerID: "kilo", modelID: "next" }
const y = { providerID: "openai", modelID: "gpt" }

function setup(current?: string) {
  const picks: Record<string, SubagentPick | undefined> = {}
  const subagent = createSessionSubagent({
    picks: () => picks,
    scope: (id) => id ?? current ?? "composer",
    set: (scope, value) => {
      if (value === undefined) delete picks[scope]
      else picks[scope] = value
    },
  })
  return { picks, subagent }
}

describe("createSessionSubagent", () => {
  it("leaves a scope untouched until it is picked", () => {
    const { subagent } = setup()
    expect(subagent.get("ses_a")).toBeUndefined()
    expect(subagent.get()).toBeUndefined()
  })

  it("stores a model, a reset and a replacement per scope", () => {
    const { picks, subagent } = setup()
    subagent.put("ses_a", x)
    subagent.put("ses_b", y)
    expect(subagent.get("ses_a")).toEqual(x)
    expect(subagent.get("ses_b")).toEqual(y)
    subagent.put("ses_a", null)
    expect(subagent.get("ses_a")).toBeNull()
    expect(picks.ses_b).toEqual(y)
  })

  it("copies the model instead of keeping the caller's object", () => {
    const { subagent } = setup()
    const value = { providerID: "kilo", modelID: "next" }
    subagent.put("ses_a", value)
    value.modelID = "changed"
    expect(subagent.get("ses_a")).toEqual(x)
  })

  it("resolves an omitted scope like the main model pick: open session, else the composer", () => {
    const open = setup("ses_open")
    open.subagent.put(undefined, x)
    expect(open.picks).toEqual({ ses_open: x })
    expect(open.subagent.get()).toEqual(x)

    const none = setup()
    none.subagent.put(undefined, y)
    expect(none.picks).toEqual({ composer: y })
    expect(none.subagent.get("composer")).toEqual(y)
  })

  it("moves a pick to another scope and forgets the source", () => {
    const { picks, subagent } = setup()
    subagent.put("composer", x)
    subagent.move("composer", "draft")
    expect(picks).toEqual({ draft: x })
    subagent.move("draft", "ses_a")
    expect(picks).toEqual({ ses_a: x })
  })

  it("moves a reset as a reset", () => {
    const { picks, subagent } = setup()
    subagent.put("draft", null)
    subagent.move("draft", "ses_a")
    expect(picks).toEqual({ ses_a: null })
  })

  it("moving an untouched scope leaves the target alone", () => {
    const { picks, subagent } = setup()
    subagent.put("ses_a", x)
    subagent.move("draft", "ses_a")
    expect(picks).toEqual({ ses_a: x })
  })

  it("recovers a stored choice only for an untouched scope", () => {
    const { picks, subagent } = setup()
    subagent.recover({ id: "ses_a", subagent: x })
    expect(picks.ses_a).toEqual(x)

    subagent.put("ses_b", y)
    subagent.recover({ id: "ses_b", subagent: x })
    expect(picks.ses_b).toEqual(y)

    subagent.put("ses_c", null)
    subagent.recover({ id: "ses_c", subagent: x })
    expect(picks.ses_c).toBeNull()
  })

  it("does not recover a missing or null choice", () => {
    const { picks, subagent } = setup()
    subagent.recover({ id: "ses_a" })
    subagent.recover({ id: "ses_b", subagent: null })
    expect(picks).toEqual({})
  })
})

describe("SessionProvider subagent picks", () => {
  it(
    "keeps the pick per scope, sends it with prompts and never writes config",
    () => fixture("session-subagent"),
    90_000,
  )
})
