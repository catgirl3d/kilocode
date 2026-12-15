import { describe, expect, it } from "bun:test"
import { collapseMode } from "../../webview-ui/src/utils/message-collapse"

describe("user message collapse", () => {
  it("leaves a ten-line message fully visible", () => {
    expect(collapseMode({ content: 195, lineHeight: 19.5, expanded: false })).toBe("short")
  })

  it("collapses an eleven-line message", () => {
    expect(collapseMode({ content: 215, lineHeight: 19.5, expanded: false })).toBe("collapsed")
  })

  it("keeps an expanded long message expanded", () => {
    expect(collapseMode({ content: 215, lineHeight: 19.5, expanded: true })).toBe("expanded")
  })

  it("leaves injected prompts to their own preview", () => {
    expect(collapseMode({ content: 800, lineHeight: 19.5, expanded: false, managed: false })).toBe("short")
  })

  it("shows a short message in full even when marked expanded", () => {
    expect(collapseMode({ content: 195, lineHeight: 19.5, expanded: true })).toBe("short")
  })
})
