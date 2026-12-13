import { describe, expect, test } from "bun:test"
import { typedPrompt } from "../src/capture/capture"

describe("typed consolidation prompt", () => {
  test("caps saves per turn and treats relayed reports as task material", () => {
    expect(typedPrompt).toContain("save at most 2 items per turn")
    expect(typedPrompt).toContain("Relayed material rule:")
    expect(typedPrompt).toContain("treat it as task material")
    expect(typedPrompt).toContain("will this still be true and useful in a different task a month from now?")
  })
})
