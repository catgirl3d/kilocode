import { describe, expect, test } from "bun:test"
import { DECISIONS_LIMIT, render } from "../../../src/kilocode/tool/advisor-decisions"

describe("advisor decisions", () => {
  test("returns undefined for an empty list", () => {
    expect(render([])).toBeUndefined()
  })

  test("keeps the oldest-first order and formats each line", () => {
    expect(
      render([
        { question: "  Which mode? ", answer: " light " },
        { question: "Keep the API?", answer: "yes" },
      ]),
    ).toBe('- "Which mode?" → light\n- "Keep the API?" → yes')
  })

  test("renders an empty answer as Unanswered", () => {
    expect(render([{ question: "Which mode?", answer: "   " }])).toBe('- "Which mode?" → Unanswered')
  })

  test("drops the oldest entries whole when the limit is exceeded", () => {
    const items = Array.from({ length: 10 }, (_, index) => ({
      question: `q${index}`,
      answer: "a".repeat(1000),
    }))
    const output = render(items)
    const lines = output?.split("\n") ?? []
    expect(lines).toHaveLength(7)
    expect(lines[0]).toContain('"q3"')
    expect(lines.at(-1)).toContain('"q9"')
    expect(output?.length).toBeLessThanOrEqual(DECISIONS_LIMIT)
  })

  test("truncates a single entry longer than the entry limit", () => {
    const output = render([{ question: "q", answer: "x".repeat(2500) }])
    if (output === undefined) throw new Error("expected a rendered decision")
    expect(output.startsWith('- "q" → ')).toBe(true)
    expect(output.endsWith(" (truncated)")).toBe(true)
    expect(output).toHaveLength(2012)
  })
})
