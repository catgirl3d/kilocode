import { describe, it } from "bun:test"
import { fixture } from "../fixtures/run"

describe("subagent model flow", () => {
  it(
    "picks in the real selector and sends through the real session store and webview channel",
    () => fixture("subagent-model-flow"),
    120_000,
  )
})
