import { describe, expect, it } from "bun:test"
import { playAll, prepare, run } from "../../src/services/attention/sound"

describe("sound sequence files", () => {
  const exists =
    (...files: string[]) =>
    (file: string) =>
      files.includes(file)

  it("drops a missing intro but keeps the event", () => {
    expect(prepare(["intro", "event"], "event", exists("event"))).toEqual({
      files: ["event"],
      missing: ["intro"],
      requiredMissing: false,
    })
  })

  it("stays silent when the event is missing", () => {
    expect(prepare(["intro", "event"], "event", exists("intro"))).toEqual({
      files: [],
      missing: ["event"],
      requiredMissing: true,
    })
  })

  it("plays the event after a failed intro and reports the event result", async () => {
    const calls: string[] = []
    const ok = await playAll(["intro", "event"], "event", async (file) => {
      calls.push(file)
      return file === "event"
    })
    expect(ok).toBe(true)
    expect(calls).toEqual(["intro", "event"])
  })

  it("returns false when the event fails even if the intro played", async () => {
    expect(await playAll(["intro", "event"], "event", async (file) => file === "intro")).toBe(false)
  })

  it("returns false quickly when a sound command exceeds its wait", async () => {
    const start = Date.now()
    const ok = await run([{ cmd: process.execPath, args: ["-e", "setTimeout(() => {}, 5000)"] }], 100)

    expect(ok).toBe(false)
    expect(Date.now() - start).toBeLessThan(2000)
  }, 7000)
})
