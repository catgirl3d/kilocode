import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Command } from "../../../src/command"
import { reviewCommand } from "../../../src/kilocode/review/command"
import { TRACKS, narrow } from "../../../src/kilocode/review/tracks"
import { SuggestionAcceptPayload } from "../../../src/kilocode/server/httpapi/groups/suggestion"
import { Suggestion } from "../../../src/kilocode/suggestion"
import { DESCRIPTION, Params, resolvePrompt } from "../../../src/kilocode/suggestion/tool"
import { provideTestInstance, tmpdir } from "../../fixture/fixture"

const review = { label: "Start review", prompt: "/review uncommitted" }

async function ask(input: {
  action?: Suggestion.Action
  tracks?: Suggestion.Info["tracks"]
  accept?: Suggestion.Info["tracks"]
}) {
  await using tmp = await tmpdir({ git: true })
  return await provideTestInstance({
    directory: tmp.path,
    fn: async () => {
      const pending = Suggestion.show({
        sessionID: "ses_test",
        text: "Review the changes?",
        actions: [input.action ?? review],
        tracks: input.tracks,
      })
      const item = (await Suggestion.list()).at(0)!
      await Suggestion.accept({ requestID: item.id, index: 0, tracks: input.accept })
      return { item, action: await pending }
    },
  })
}

describe("suggested review tracks", () => {
  test("shows the tracks the agent preselected", async () => {
    const result = await ask({ tracks: ["business logic", "security"] })
    expect(result.item.tracks).toEqual(["business logic", "security"])
  })

  test("runs exactly the tracks the user left checked", async () => {
    const result = await ask({ tracks: ["business logic", "security"], accept: ["performance", "business logic"] })
    expect(result.action.prompt).toBe("/review uncommitted only business logic, performance")
  })

  test("runs the preselected tracks when the client cannot change them", async () => {
    const result = await ask({ tracks: ["business logic", "duplication and dead code"] })
    expect(result.action.prompt).toBe("/review uncommitted only business logic, duplication and dead code")
  })

  test("leaves the choice to the review when the agent named no tracks", async () => {
    const result = await ask({})
    expect(result.action.prompt).toBe("/review uncommitted")
  })

  test("leaves other prompts alone", async () => {
    const result = await ask({ action: { label: "Test", prompt: "Run the tests." }, tracks: ["security"] })
    expect(result.action.prompt).toBe("Run the tests.")
  })

  test("passes the chosen tracks to the review as exact guidance, so it does not ask again", async () => {
    const commands = Command.Service.of({
      get: (name) => Effect.succeed(name === "review" ? reviewCommand() : undefined),
      list: () => Effect.succeed([reviewCommand()]),
    })
    const out = await Effect.runPromise(resolvePrompt(narrow("/review worktree", ["security"]), commands))
    expect(out).toContain("## User Input\n\nworktree only security")
    expect(out).toContain("or when the user guidance already names the exact tracks")
  })

  test("accepts only known tracks and at least one", () => {
    const decode = Schema.decodeUnknownSync(SuggestionAcceptPayload)
    expect(decode({ index: 0 })).toEqual({ index: 0 })
    expect(decode({ index: 0, tracks: ["deploy safety"] }).tracks).toEqual(["deploy safety"])
    expect(() => decode({ index: 0, tracks: [] })).toThrow()
    expect(() => decode({ index: 0, tracks: ["style"] })).toThrow()
  })

  test("gives the agent the same track table as the review", () => {
    const template = reviewCommand().template as string
    const table = (text: string) =>
      text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => TRACKS.some((track) => line.startsWith(`| ${track} |`)))
    expect(table(DESCRIPTION)).toHaveLength(TRACKS.length)
    expect(table(DESCRIPTION)).toEqual(table(template))
    expect(template).not.toContain("$TRACKS")
    expect(DESCRIPTION).not.toContain("$TRACKS")
  })

  test("lets the agent preselect tracks in the tool call", () => {
    const decode = Schema.decodeUnknownSync(Params)
    expect(decode({ suggest: "Review?", actions: [review], tracks: ["performance"] }).tracks).toEqual(["performance"])
    expect(() => decode({ suggest: "Review?", actions: [review], tracks: ["style"] })).toThrow()
  })
})
