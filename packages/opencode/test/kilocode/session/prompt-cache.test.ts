import { describe, expect, test } from "bun:test"
import { KiloPromptCache } from "@/kilocode/session/prompt-cache"

const session = () => `ses_${crypto.randomUUID()}`
const entry = (file: string, text: string) => `Instructions from: ${file}\n${text}`
const repo = "/repo/AGENTS.md"
const home = "/home/user/.config/kilo/AGENTS.md"

describe("KiloPromptCache rules", () => {
  test("a notice comes back when the message that carried it is no longer visible", () => {
    const id = session()
    const pinned = [entry(repo, "rule one")]
    expect(KiloPromptCache.check({ session: id, messages: ["m1"], message: "m1", current: pinned })).toEqual(pinned)
    expect(
      KiloPromptCache.check({
        session: id,
        messages: ["m1", "m2"],
        message: "m2",
        current: [entry(repo, "rule two")],
      }),
    ).toEqual(pinned)
    expect(KiloPromptCache.notes(id).map((note) => note.message)).toEqual(["m2"])
    KiloPromptCache.check({ session: id, messages: ["m1", "m3"], message: "m3", current: [entry(repo, "rule two")] })
    expect(KiloPromptCache.notes(id).map((note) => note.message)).toEqual(["m3"])
  })

  test("the notice names only the file that differs", () => {
    const id = session()
    KiloPromptCache.check({
      session: id,
      messages: ["m1"],
      message: "m1",
      current: [entry(repo, "a"), entry(home, "b")],
    })
    KiloPromptCache.check({
      session: id,
      messages: ["m1", "m2"],
      message: "m2",
      current: [entry(repo, "a changed"), entry(home, "b")],
    })
    const notes = KiloPromptCache.notes(id)
    expect(notes).toHaveLength(1)
    expect(notes.at(0)?.text).toContain(`- ${repo}`)
    expect(notes.at(0)?.text).not.toContain(home)
  })

  test("rules() is undefined for a new user message or a changed first message", () => {
    const id = session()
    const current = [entry(repo, "rule one")]
    expect(KiloPromptCache.rules({ session: id, start: "m1", message: "m1" })).toBeUndefined()
    KiloPromptCache.check({ session: id, messages: ["m1"], message: "m1", current })
    expect(KiloPromptCache.rules({ session: id, start: "m1", message: "m2" })).toBeUndefined()
    expect(KiloPromptCache.rules({ session: id, start: "m0", message: "m1" })).toBeUndefined()
    expect(KiloPromptCache.rules({ session: id, start: "m1", message: "m1" })).toEqual(current)
  })
})
