import { describe, it } from "bun:test"
import { fixture } from "../fixtures/run"

describe("prompt send failure", () => {
  it(
    "a prompt the webview channel refuses fails visibly and keeps the draft",
    () => fixture("prompt-send-failure"),
    120_000,
  )
})
