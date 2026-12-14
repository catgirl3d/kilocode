import { describe, expect, it } from "bun:test"
import { messageTurns } from "../../webview-ui/src/context/session-queue"
import { partitionRows, retainTurn, transcriptRows } from "../../webview-ui/src/context/transcript-rows"
import type { Message, Part } from "../../webview-ui/src/types/messages"

const base = {
  sessionID: "session",
  createdAt: "2026-01-01T00:00:00.000Z",
  time: { created: 1 },
}

const user = (id: string, opts: Partial<Message> = {}): Message => ({ ...base, id, role: "user", ...opts })
const assistant = (id: string, parentID: string, opts: Partial<Message> = {}): Message => ({
  ...base,
  id,
  parentID,
  role: "assistant",
  ...opts,
})
const part = (id: string, messageID: string): Part => ({ id, messageID, type: "text", text: id })
const tool = (id: string, messageID: string): Part => ({
  id,
  messageID,
  type: "tool",
  callID: id,
  tool: "bash",
  state: { status: "completed", input: {}, output: "" },
})
const lookup = (values: Record<string, Part[]>) => (id: string) => values[id] ?? []

describe("transcriptRows", () => {
  it("preserves turn order across user, bounded assistant, diff, and error rows", () => {
    const u1 = user("u1", { summary: { diffs: [{ file: "a.ts" }] } })
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1", { error: { name: "ProviderError" } })
    const u2 = user("u2")
    const a3 = assistant("a3", "u2")
    const parts = {
      u1: [part("up1", "u1")],
      a1: Array.from({ length: 10 }, (_, i) => part(`p${i}`, "a1")),
      a2: [part("p10", "a2")],
      a3: [part("p11", "a3")],
    }

    const rows = transcriptRows(messageTurns([u1, a1, a2, u2, a3]), lookup(parts))

    expect(rows.map((row) => `${row.turn}:${row.type}`)).toEqual([
      "u1:user",
      "u1:assistant",
      "u1:assistant",
      "u1:assistant",
      "u1:diff",
      "u1:error",
      "u2:user",
      "u2:assistant",
    ])
    expect(rows.filter((row) => row.type === "assistant").map((row) => row.parts.length)).toEqual([8, 2, 1, 1])
  })

  it("uses the configured bound and keeps an empty assistant renderable", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1")
    const rows = transcriptRows(
      messageTurns([u1, a1, a2]),
      lookup({ a1: Array.from({ length: 7 }, (_, i) => part(`p${i}`, "a1")) }),
      { size: 3 },
    )

    const assistants = rows.filter((row) => row.type === "assistant")
    expect(assistants.map((row) => row.parts.length)).toEqual([3, 3, 1, 0])
    expect(assistants.map((row) => row.last)).toEqual([undefined, undefined, true, true])
  })

  it("marks only the final visible chunk, even when hidden parts follow it", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const hidden = part("hidden", "a1")
    const rows = transcriptRows(
      messageTurns([u1, a1]),
      lookup({ a1: [part("p0", "a1"), part("p1", "a1"), hidden, part("p2", "a1")] }),
      { size: 2, revert: { messageID: "a1", partID: "hidden" } },
    )
    const assistants = rows.filter((row) => row.type === "assistant")

    expect(assistants.map((row) => row.parts.map((item) => item.id))).toEqual([["p0", "p1"]])
    expect(assistants.map((row) => row.last)).toEqual([true])
  })

  it("replaces a row when its last-chunk marker changes", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const parts = [part("p0", "a1"), part("p1", "a1")]
    const first = transcriptRows(messageTurns([u1, a1]), lookup({ a1: parts }), {
      size: 2,
      live: new Set(["u1"]),
    })
    const second = transcriptRows(
      messageTurns([u1, a1]),
      lookup({ a1: [...parts, part("p2", "a1"), part("p3", "a1")] }),
      { size: 2, live: new Set(["u1"]) },
      first,
    )
    const before = first.filter((row) => row.type === "assistant")
    const after = second.filter((row) => row.type === "assistant")

    expect(before.map((row) => row.last)).toEqual([true])
    expect(after.map((row) => row.last)).toEqual([undefined, true])
    expect(after[0]?.parts).toEqual(before[0]?.parts)
    expect(after[0]).not.toBe(before[0])
  })

  it("omits synthetic users for partial turns and carries row metadata", () => {
    const a1 = assistant("a1", "u1")
    const rows = transcriptRows(messageTurns([a1]), lookup({ a1: [part("p1", "a1")] }), {
      queued: new Set(["u1"]),
      live: new Set(["u1"]),
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ type: "assistant", turn: "u1", partial: true, queued: true, live: true })
  })

  it("omits queued user rows without visible content", () => {
    const cases: Part[][] = [
      [],
      [{ ...part("context", "u1"), synthetic: true }],
      [{ ...part("blank", "u1"), text: " \n\t" }],
      [{ id: "compact", messageID: "u1", type: "compaction", auto: true }],
      [{ id: "file", messageID: "u1", type: "file", mime: "text/plain", url: "data:,context" }],
    ]

    for (const parts of cases) {
      const rows = transcriptRows(messageTurns([user("u1")]), lookup({ u1: parts }), {
        queued: new Set(["u1"]),
      })

      expect(rows).toEqual([])
    }
  })

  it("shows a queued message when its visible text arrives after metadata and context", () => {
    const turns = messageTurns([user("u1")])
    const opts = { queued: new Set(["u1"]) }
    const parts: Record<string, Part[]> = {}
    const get = lookup(parts)
    const empty = transcriptRows(turns, get, opts)
    expect(empty).toEqual([])

    parts.u1 = [{ ...part("context", "u1"), synthetic: true }]
    const hidden = transcriptRows(turns, get, opts, empty)
    expect(hidden).toEqual([])

    parts.u1 = [...parts.u1, part("prompt", "u1")]
    const ready = transcriptRows(turns, get, opts, hidden)
    expect(ready).toHaveLength(1)
    expect(ready[0]).toMatchObject({ type: "user", key: "u1:user", queued: true, parts: parts.u1 })
    expect(turns[0]?.user.id).toBe("u1")
  })

  it("keeps queued image and PDF attachments visible without prompt text", () => {
    for (const mime of ["image/png", "application/pdf"]) {
      const parts: Part[] = [
        { ...part("context", "u1"), synthetic: true },
        { id: "file", messageID: "u1", type: "file", mime, url: "data:,attachment" },
      ]
      const rows = transcriptRows(messageTurns([user("u1")]), lookup({ u1: parts }), {
        queued: new Set(["u1"]),
      })

      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ type: "user", queued: true, parts })
    }
  })

  it("preserves assistant, diff, and error rows when an internal queued user row is hidden", () => {
    const u1 = user("u1", { summary: { diffs: [{ file: "a.ts" }] } })
    const a1 = assistant("a1", "u1", { error: { name: "ProviderError" } })
    const rows = transcriptRows(
      messageTurns([u1, a1]),
      lookup({ u1: [{ ...part("context", "u1"), synthetic: true }], a1: [part("reply", "a1")] }),
      { queued: new Set(["u1"]) },
    )

    expect(rows.map((row) => `${row.turn}:${row.type}`)).toEqual(["u1:assistant", "u1:diff", "u1:error"])
    expect(rows[0]?.message).toBe(a1)
  })

  it("does not show a blank queued row when only a later text part has content", () => {
    const rows = transcriptRows(
      messageTurns([user("u1")]),
      lookup({ u1: [{ ...part("first", "u1"), text: "" }, part("later", "u1")] }),
      { queued: new Set(["u1"]) },
    )

    expect(rows).toEqual([])
  })

  it("places only the first visible non-abort error after diffs", () => {
    const u1 = user("u1", { summary: { diffs: [{ file: "a.ts" }] } })
    const a1 = assistant("a1", "u1", { error: { name: "MessageAbortedError" } })
    const a2 = assistant("a2", "u1", { error: { name: "HiddenError" } })
    const a3 = assistant("a3", "u1", { error: { name: "ShownError" } })
    const rows = transcriptRows(messageTurns([u1, a1, a2, a3]), lookup({}), { hidden: (id) => id === "a2" })

    expect(rows.slice(-2).map((row) => row.type)).toEqual(["diff", "error"])
    expect(rows.at(-1)).toMatchObject({ type: "error", message: a3, error: a3.error })
  })

  it("hides provider errors at and after an assistant part boundary", () => {
    const revert = { messageID: "message_2", partID: "part_2" }
    const u1 = user("message_1")
    const a1 = assistant("message_2", "message_1", { error: { name: "ProviderError" } })
    const a2 = assistant("message_3", "message_1", { error: { name: "ProviderError" } })
    const parts = { message_2: [part("part_1", "message_2"), part("part_2", "message_2")] }
    const rows = transcriptRows(messageTurns([u1, a1, a2], revert), lookup(parts), { revert })

    expect(rows.map((row) => row.type)).toEqual(["user", "assistant"])
    expect(rows.filter((row) => row.type === "assistant").flatMap((row) => row.parts.map((item) => item.id))).toEqual([
      "part_1",
    ])
    expect(rows.some((row) => row.message.id === "message_3")).toBe(false)
  })

  it("keeps provider errors before an assistant part boundary", () => {
    const revert = { messageID: "message_3", partID: "part_2" }
    const u1 = user("message_1")
    const a1 = assistant("message_2", "message_1", { error: { name: "ProviderError" } })
    const a2 = assistant("message_3", "message_1")
    const parts = { message_3: [part("part_1", "message_3"), part("part_2", "message_3")] }
    const rows = transcriptRows(messageTurns([u1, a1, a2], revert), lookup(parts), { revert })

    expect(rows.at(-1)).toMatchObject({ type: "error", message: a1 })
  })

  it("projects snapshot status through an assistant part boundary", () => {
    const revert = { messageID: "a1", partID: "boundary" }
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const before: Part = { id: "before", messageID: "a1", type: "step-start", snapshot: "before-hash" }
    const boundary = part("boundary", "a1")
    const after: Part = { id: "after", messageID: "a1", type: "step-finish", snapshot: "after-hash" }
    const rows = transcriptRows(messageTurns([u1, a1], revert), lookup({ a1: [before, boundary, after] }), { revert })
    const diff = rows.find((row) => row.type === "diff")

    expect(rows.filter((row) => row.type === "assistant").flatMap((row) => row.parts.map((item) => item.id))).toEqual([
      "before",
    ])
    expect(diff).toMatchObject({
      type: "diff",
      snapshot: { running: false, events: [{ phase: "baseline", hash: "before-hash" }] },
    })
  })

  it("keeps assistant IDs on diff rows for snapshot hydration", () => {
    const u1 = user("u1", { summary: { diffs: [{ file: "a.ts" }] } })
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1")
    const first = transcriptRows(messageTurns([u1, a1]), lookup({}))
    const second = transcriptRows(messageTurns([u1, a1, a2]), lookup({}), {}, first)
    const diff = second.find((row) => row.type === "diff")

    expect(diff).toMatchObject({ type: "diff", assistantIDs: ["a1", "a2"] })
    expect(diff).not.toBe(first.find((row) => row.type === "diff"))
  })

  it("keeps keys stable when older turns are prepended and parts are appended", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const parts = Array.from({ length: 8 }, (_, i) => part(`p${i}`, "a1"))
    const current = transcriptRows(messageTurns([u1, a1]), lookup({ a1: parts }))
    const older = user("u0")
    const next = transcriptRows(messageTurns([older, u1, a1]), lookup({ a1: [...parts, part("p8", "a1")] }))

    expect(next.find((row) => row.type === "user" && row.turn === "u1")?.key).toBe(current[0]?.key)
    expect(next.find((row) => row.type === "assistant" && row.parts[0]?.id === "p0")?.key).toBe(current[1]?.key)
  })

  it("reuses unchanged rows across prepend and append updates", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const p1 = part("p1", "a1")
    const first = transcriptRows(messageTurns([u1, a1, u2]), lookup({ a1: [p1] }))
    const u0 = user("u0")
    const a2 = assistant("a2", "u2")
    const second = transcriptRows(messageTurns([u0, u1, a1, u2, a2]), lookup({ a1: [p1] }), {}, first)

    expect(second[1]).toBe(first[0])
    expect(second[2]).toBe(first[1])
    expect(second[3]).not.toBe(first[2])
    expect(second[4]).not.toBe(first[2])
  })

  it("selects the last real assistant text part as the copy target", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1")
    const synthetic: Part = { ...part("p2", "a2"), synthetic: true }
    const blank: Part = { ...part("p3", "a2"), text: " " }
    const rows = transcriptRows(messageTurns([u1, a1, a2]), lookup({ a1: [part("p1", "a1")], a2: [synthetic, blank] }))

    expect(rows.filter((row) => row.type === "assistant").map((row) => row.copy)).toEqual(["p1", "p1"])
  })

  it("keeps historical copy rows while hiding the live turn copy row", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const a2 = assistant("a2", "u2")
    const rows = transcriptRows(
      messageTurns([u1, a1, u2, a2]),
      lookup({ a1: [part("p1", "a1")], a2: [part("p2", "a2")] }),
      { live: new Set(["u2"]) },
    )

    expect(rows.filter((row) => row.type === "assistant").map((row) => ({ turn: row.turn, copy: row.copy }))).toEqual([
      { turn: "u1", copy: "p1" },
      { turn: "u2", copy: undefined },
    ])
  })

  it("keeps compaction replies ordered under the compacted turn and respects revert turns", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2", {
      parts: [{ id: "compact", messageID: "u2", type: "compaction", auto: false }],
    })
    const a2 = assistant("a2", "u1")
    const u3 = user("u3")
    const turns = messageTurns([u1, a1, u2, a2, u3], { messageID: "u3" })
    const rows = transcriptRows(turns, (id) => (id === "u2" ? (u2.parts ?? []) : []))

    expect(rows.map((row) => `${row.turn}:${row.message.id}`)).toEqual(["u1:u1", "u1:a1", "u2:u2", "u2:a2"])
  })

  it("renders a compaction divider row instead of an empty user bubble", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const a2 = assistant("a2", "u2", { summary: true })
    const rows = transcriptRows(
      messageTurns([u1, a1, u2, a2]),
      lookup({
        u1: [part("p1", "u1")],
        u2: [{ id: "c1", messageID: "u2", type: "compaction", auto: false }],
        a2: [part("p2", "a2")],
      }),
    )

    expect(rows.map((row) => `${row.turn}:${row.type}`)).toEqual([
      "u1:user",
      "u1:assistant",
      "u2:compaction",
      "u2:assistant",
    ])
  })

  it("marks only the newest compaction row as undoable", () => {
    const c1 = user("c1")
    const s1 = assistant("s1", "c1", { summary: true })
    const u1 = user("u1")
    const c2 = user("c2")
    const s2 = assistant("s2", "c2", { summary: true })
    const marker = (id: string): Part[] => [{ id: `p-${id}`, messageID: id, type: "compaction", auto: false }]
    const rows = transcriptRows(messageTurns([c1, s1, u1, c2, s2]), lookup({ c1: marker("c1"), c2: marker("c2") }))

    expect(rows.filter((row) => row.type === "compaction").map((row) => [row.message.id, row.undoable])).toEqual([
      ["c1", false],
      ["c2", true],
    ])
  })

  it("updates compaction undoability when rebuilt rows reconcile with previous output", () => {
    const c1Parts: Part[] = [{ id: "p-c1", messageID: "c1", type: "compaction", auto: false }]
    const tailParts = [part("p-tail", "tail")]
    const tailReplyParts = [part("p-tail-reply", "tail-reply")]
    const c1 = user("c1", { parts: c1Parts })
    const s1 = assistant("s1", "c1", { summary: true })
    const tail = user("tail")
    const tailReply = assistant("tail-reply", "tail")
    const messagesA = [c1, s1, tail, tailReply]
    const partsA = { c1: c1Parts, tail: tailParts, "tail-reply": tailReplyParts }
    const first = transcriptRows(
      messageTurns(messagesA, undefined, (message) => lookup(partsA)(message.id)),
      lookup(partsA),
    )
    const controlParts = { ...partsA }
    const control = transcriptRows(
      messageTurns([...messagesA], undefined, (message) => lookup(controlParts)(message.id)),
      lookup(controlParts),
      {},
      first,
    )
    const firstCompaction = first.find((row) => row.type === "compaction")

    expect(first.filter((row) => row.type === "compaction").map((row) => [row.message.id, row.undoable])).toEqual([
      ["c1", true],
    ])
    expect(firstCompaction).toMatchObject({
      type: "compaction",
      key: "c1:compaction",
      turn: "c1",
      partial: false,
      queued: false,
      live: false,
      message: c1,
      undoable: true,
    })
    expect(control.find((row) => row.type === "compaction")).toBe(firstCompaction)

    const c2Parts: Part[] = [{ id: "p-c2", messageID: "c2", type: "compaction", auto: false }]
    const c2 = user("c2", { parts: c2Parts })
    const s2 = assistant("s2", "c2", { summary: true })
    const messagesB = [...messagesA, c2, s2]
    const partsB = { ...partsA, c2: c2Parts }
    const second = transcriptRows(
      messageTurns(messagesB, undefined, (message) => lookup(partsB)(message.id)),
      lookup(partsB),
      {},
      first,
    )
    const secondC1 = second.find((row) => row.type === "compaction" && row.message.id === "c1")
    const secondC2 = second.find((row) => row.type === "compaction" && row.message.id === "c2")

    expect(second.filter((row) => row.type === "compaction").map((row) => [row.message.id, row.undoable])).toEqual([
      ["c1", false],
      ["c2", true],
    ])
    expect(secondC1).toMatchObject({
      type: "compaction",
      key: "c1:compaction",
      turn: "c1",
      partial: false,
      queued: false,
      live: false,
      message: c1,
      undoable: false,
    })
    expect(secondC2).toMatchObject({ key: "c2:compaction", message: c2, undoable: true })
    expect(secondC1).not.toBe(firstCompaction)
    expect(second.find((row) => row.message === tail)).toBe(first.find((row) => row.message === tail))
    expect(second.find((row) => row.message === tailReply)).toBe(first.find((row) => row.message === tailReply))

    const messagesC = [...messagesA]
    const partsC = { ...partsA }
    const third = transcriptRows(
      messageTurns(messagesC, undefined, (message) => lookup(partsC)(message.id)),
      lookup(partsC),
      {},
      second,
    )
    const thirdC1 = third.find((row) => row.type === "compaction" && row.message.id === "c1")

    expect(third.filter((row) => row.type === "compaction").map((row) => [row.message.id, row.undoable])).toEqual([
      ["c1", true],
    ])
    expect(thirdC1).toMatchObject({
      type: "compaction",
      key: "c1:compaction",
      turn: "c1",
      partial: false,
      queued: false,
      live: false,
      message: c1,
      undoable: true,
    })
    expect(thirdC1).not.toBe(secondC1)
    expect(third.some((row) => row.turn === "c2")).toBe(false)
    expect(third.find((row) => row.message === tail)).toBe(second.find((row) => row.message === tail))
    expect(third.find((row) => row.message === tailReply)).toBe(second.find((row) => row.message === tailReply))
  })

  it("does not offer undo for compaction markers hidden behind an active revert", () => {
    const c1 = user("c1")
    const s1 = assistant("s1", "c1", { summary: true })
    const u1 = user("u1")
    const c2 = user("c2")
    const s2 = assistant("s2", "c2", { summary: true })
    const marker = (id: string): Part[] => [{ id: `p-${id}`, messageID: id, type: "compaction", auto: false }]
    const revert = { messageID: "u1" }
    const turns = messageTurns([c1, s1, u1, c2, s2], revert)
    const rows = transcriptRows(turns, lookup({ c1: marker("c1"), c2: marker("c2") }), { revert })

    expect(rows.filter((row) => row.type === "compaction").map((row) => [row.message.id, row.undoable])).toEqual([
      ["c1", false],
    ])
  })

  it("replaces only rows whose data or metadata changed", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const p1 = part("p1", "a1")
    const first = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [p1] }))
    const changed = { ...p1, text: "changed" }
    const second = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [changed] }), {}, first)

    expect(second[0]).toBe(first[0])
    expect(second[1]).not.toBe(first[1])

    const live = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [changed] }), { live: new Set(["u1"]) }, second)
    expect(live[0]).not.toBe(second[0])
    expect(live[1]).not.toBe(second[1])
  })

  it("attaches finish time and duration to the row that carries the copy part", () => {
    const u1 = user("u1", { time: { created: 1_000 } })
    const a1 = assistant("a1", "u1", { finish: "stop", time: { created: 1_500, completed: 3_500 } })
    const rows = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [part("p1", "a1")] }))

    expect(rows.find((row) => row.type === "assistant")).toMatchObject({
      timing: { completedAt: 3_500, durationMs: 2_500 },
    })
  })

  it("keeps timing on the copy row when non-text parts follow in a later chunk", () => {
    const u1 = user("u1", { time: { created: 1_000 } })
    const a1 = assistant("a1", "u1", { finish: "stop", time: { created: 1_500, completed: 3_500 } })
    const rows = transcriptRows(
      messageTurns([u1, a1]),
      lookup({ a1: [part("p0", "a1"), part("p1", "a1"), tool("t2", "a1"), tool("t3", "a1")] }),
      { size: 2 },
    )
    const assistants = rows.filter((row) => row.type === "assistant")

    expect(assistants).toHaveLength(2)
    expect(assistants[0]?.timing).toEqual({ completedAt: 3_500, durationMs: 2_500 })
    expect(assistants[1]?.timing).toBeUndefined()
  })

  it("keeps timing on the copy row when a later assistant message has no visible parts", () => {
    const u1 = user("u1", { time: { created: 1_000 } })
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1", { finish: "stop", time: { created: 1_600, completed: 3_600 } })
    const rows = transcriptRows(messageTurns([u1, a1, a2]), lookup({ a1: [part("p1", "a1")] }))
    const assistants = rows.filter((row) => row.type === "assistant")

    expect(assistants[0]?.timing).toEqual({ completedAt: 3_600, durationMs: 2_600 })
    expect(assistants[1]?.timing).toBeUndefined()
  })

  it("omits turn timing while the last assistant message is still running", () => {
    const u1 = user("u1", { time: { created: 1_000 } })
    const a1 = assistant("a1", "u1", { time: { created: 1_500 } })
    const rows = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [part("p1", "a1")] }))

    expect(rows.find((row) => row.type === "assistant")?.timing).toBeUndefined()
  })

  it("omits turn timing when the turn ends on a tool call", () => {
    const u1 = user("u1", { time: { created: 1_000 } })
    const a1 = assistant("a1", "u1", { finish: "tool-calls", time: { created: 1_500, completed: 3_500 } })
    const rows = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [part("p1", "a1")] }))

    expect(rows.find((row) => row.type === "assistant")?.timing).toBeUndefined()
  })

  it("moves an idle turn snapshot onto the copy row and drops the empty diff row", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const start: Part = { id: "start", messageID: "a1", type: "step-start", snapshot: "base" }
    const finish: Part = { id: "finish", messageID: "a1", type: "step-finish", snapshot: "final" }
    const rows = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [start, part("p1", "a1"), finish] }))
    const owner = rows.find((row) => row.type === "assistant" && row.message.id === "a1")

    expect(rows.some((row) => row.type === "diff")).toBe(false)
    expect(owner).toMatchObject({
      status: {
        ids: ["a1"],
        snapshot: {
          running: false,
          events: [
            { phase: "baseline", hash: "base" },
            { phase: "final", hash: "final" },
          ],
        },
      },
    })
  })

  it("keeps the snapshot on the diff row while the turn is live", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const start: Part = { id: "start", messageID: "a1", type: "step-start", snapshot: "base" }
    const rows = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [start, part("p1", "a1")] }), {
      live: new Set(["u1"]),
    })
    const diff = rows.find((row) => row.type === "diff")

    expect(diff).toMatchObject({ snapshot: { running: false, events: [{ phase: "baseline", hash: "base" }] } })
    expect(rows.some((row) => row.type === "assistant" && row.status)).toBe(false)
  })

  it("keeps a diff row without a snapshot when the turn advertises changes", () => {
    const u1 = user("u1", { summary: { diffs: [{ file: "a.ts" }] } })
    const a1 = assistant("a1", "u1")
    const finish: Part = { id: "finish", messageID: "a1", type: "step-finish", snapshot: "final" }
    const rows = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [part("p1", "a1"), finish] }))
    const owner = rows.find((row) => row.type === "assistant" && row.message.id === "a1")
    const diff = rows.find((row) => row.type === "diff")

    expect(owner).toMatchObject({ status: { ids: ["a1"], snapshot: { events: [{ phase: "final", hash: "final" }] } } })
    expect(diff).toMatchObject({
      diffs: [{ file: "a.ts" }],
      assistantIDs: ["a1"],
      snapshot: undefined,
    })
  })

  it("attaches the turn status to the row whose part carries the copy button", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1")
    const rows = transcriptRows(messageTurns([u1, a1, a2]), lookup({ a1: [part("p1", "a1")], a2: [tool("t1", "a2")] }))
    const first = rows.find((row) => row.type === "assistant" && row.message.id === "a1")
    const second = rows.find((row) => row.type === "assistant" && row.message.id === "a2")

    expect(first).toMatchObject({ copy: "p1", status: { ids: ["a1", "a2"], snapshot: undefined } })
    expect(second?.status).toBeUndefined()
  })

  it("replaces the copy row when only the turn snapshot status changed", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1")
    const text = part("p1", "a1")
    const bash = tool("t1", "a2")
    const finish = (hash: string): Part => ({ id: "finish", messageID: "a2", type: "step-finish", snapshot: hash })
    const turns = messageTurns([u1, a1, a2])
    const first = transcriptRows(turns, lookup({ a1: [text], a2: [bash, finish("one")] }))
    const second = transcriptRows(turns, lookup({ a1: [text], a2: [bash, finish("two")] }), {}, first)
    const third = transcriptRows(turns, lookup({ a1: [text], a2: [bash, finish("two")] }), {}, second)
    const owner = (rows: typeof first) => rows.find((row) => row.type === "assistant" && row.message.id === "a1")

    expect(owner(first)).toMatchObject({ status: { snapshot: { events: [{ hash: "one" }] } } })
    expect(owner(second)).toMatchObject({ status: { snapshot: { events: [{ hash: "two" }] } } })
    expect(owner(second)).not.toBe(owner(first))
    expect(owner(third)).toBe(owner(second))
  })
})

describe("retainTurn", () => {
  it("keeps the completed turn mounted until another turn takes ownership", () => {
    const active = retainTurn(undefined, "session", "u1", false)
    expect(retainTurn(active, "session", undefined, false)).toBe(active)
    expect(retainTurn(active, "session", "u2", false)).toEqual({ sid: "session", turn: "u2" })
  })

  it("keeps the paused turn and clears it when the session changes", () => {
    const active = { sid: "session", turn: "u1" }
    expect(retainTurn(active, "session", "u2", true)).toBe(active)
    expect(retainTurn(active, "other", undefined, false)).toBeUndefined()
  })
})

describe("partitionRows", () => {
  it("keeps completed history and the active user row virtualized", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const a2 = assistant("a2", "u2")
    const parts = Array.from({ length: 18 }, (_, i) => part(`p${i}`, "a2"))
    const rows = transcriptRows(messageTurns([u1, a1, u2, a2]), lookup({ a1: [part("old", "a1")], a2: parts }), {
      live: new Set(["u2"]),
    })
    const result = partitionRows(rows, new Set(["u2"]))

    // The whole live turn renders directly; only completed turns are virtualized.
    expect(result.virtual.map((row) => `${row.turn}:${row.type}`)).toEqual(["u1:user", "u1:assistant"])
    expect(result.direct.map((row) => `${row.turn}:${row.type}`)).toEqual([
      "u2:user",
      "u2:assistant",
      "u2:assistant",
      "u2:assistant",
    ])
    expect(result.direct.flatMap((row) => (row.type === "assistant" ? row.parts : [])).map((item) => item.id)).toEqual(
      parts.map((item) => item.id),
    )
  })

  it("keeps trailing diff and error rows after the direct assistant suffix", () => {
    const u1 = user("u1", { summary: { diffs: [{ file: "a.ts" }] } })
    const a1 = assistant("a1", "u1", { error: { name: "ProviderError" } })
    const rows = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [part("p1", "a1")] }), {
      live: new Set(["u1"]),
    })
    const result = partitionRows(rows, new Set(["u1"]))

    expect(result.virtual).toEqual([])
    expect(result.direct.map((row) => row.type)).toEqual(["user", "assistant", "diff", "error"])
  })

  it("returns a completed suffix to virtual history after queue handoff", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const parts = { a1: [part("p1", "a1")], u2: [part("up2", "u2")] }
    const first = transcriptRows(messageTurns([u1, a1, u2]), lookup(parts), {
      live: new Set(["u1"]),
      queued: new Set(["u2"]),
    })
    const active = partitionRows(first, new Set(["u1"]))
    expect(active.virtual).toEqual([])
    expect(active.direct.map((row) => row.turn)).toEqual(["u1", "u1"])
    expect(active.queued.map((row) => row.turn)).toEqual(["u2"])

    const second = transcriptRows(messageTurns([u1, a1, u2]), lookup(parts), {
      live: new Set(["u2"]),
    })
    const handed = partitionRows(second, new Set(["u2"]))

    expect(handed.direct).toEqual([])
    expect(handed.virtual.filter((row) => row.turn === "u1")).toHaveLength(2)
    expect(handed.virtual.filter((row) => row.turn === "u2")).toHaveLength(1)
  })

  it("does not retain an older turn after a newer visible turn", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const rows = transcriptRows(messageTurns([u1, a1, u2]), lookup({ a1: [part("p1", "a1")] }))
    const result = partitionRows(rows, new Set(["u1"]))

    expect(result.virtual.map((row) => `${row.turn}:${row.type}`)).toEqual(["u1:user", "u1:assistant", "u2:user"])
    expect(result.direct).toEqual([])
  })

  it("skips a held turn without assistant output", () => {
    const u1 = user("u1")
    const u2 = user("u2")
    const a2 = assistant("a2", "u2")
    const rows = transcriptRows(messageTurns([u1, u2, a2]), lookup({ a2: [part("p1", "a2")] }))
    const result = partitionRows(rows, new Set(["u1", "u2"]))

    expect(result.virtual.map((row) => row.turn)).toEqual(["u1"])
    expect(result.direct.map((row) => `${row.turn}:${row.type}`)).toEqual(["u2:user", "u2:assistant"])
  })

  it("keeps queued rows after virtual and direct rows", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const rows = transcriptRows(
      messageTurns([u1, a1, u2]),
      lookup({ a1: [part("p1", "a1")], u2: [part("up2", "u2")] }),
      {
        live: new Set(["u1"]),
        queued: new Set(["u2"]),
      },
    )
    const result = partitionRows(rows, new Set(["u1"]))

    expect(result.virtual).toEqual([])
    expect(result.direct.map((row) => row.type)).toEqual(["user", "assistant"])
    expect(result.queued.map((row) => row.turn)).toEqual(["u2"])
    expect(result.queued[0]).toMatchObject({ type: "user", queued: true })
  })
})
