import { describe, expect, it } from "bun:test"
import type { EventSuggestionShown } from "@kilocode/sdk/v2/client"
import { mapSSEEventToWebviewMessage } from "../../src/kilo-provider-utils"
import { routeSuggestionWebviewMessage, type SuggestionContext } from "../../src/kilo-provider/handlers/suggestion"
import { fixture } from "../fixtures/run"

describe("suggested review tracks", () => {
  it("offers every track, keeps the user's choice, and sends only checked tracks", () => fixture("suggest-tracks"))

  it("forwards the preselected tracks to the webview", () => {
    const event: EventSuggestionShown = {
      type: "suggestion.shown",
      properties: {
        id: "sug-1",
        sessionID: "sess-1",
        text: "Review?",
        actions: [{ label: "Start review", prompt: "/review uncommitted" }],
        tracks: ["business logic", "performance"],
      },
    }
    expect(mapSSEEventToWebviewMessage(event, "sess-1")).toMatchObject({
      type: "suggestionRequest",
      suggestion: { tracks: ["business logic", "performance"] },
    })
  })

  it("passes the checked tracks to the backend", async () => {
    const calls: unknown[] = []
    const client = { suggestion: { accept: async (input: unknown) => void calls.push(input) } }
    const ctx: SuggestionContext = {
      client: client as unknown as SuggestionContext["client"],
      currentSessionId: undefined,
      trackedSessionIds: new Set(),
      sessionDirectories: new Map(),
      postMessage: () => {},
      getWorkspaceDirectory: () => "/workspace",
    }
    await routeSuggestionWebviewMessage(ctx, {
      type: "suggestionAccept",
      requestID: "sug-1",
      sessionID: "sess-1",
      index: 0,
      tracks: ["security"],
    })
    expect(calls).toEqual([{ requestID: "sug-1", index: 0, tracks: ["security"], directory: "/workspace" }])
  })
})
