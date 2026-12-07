import { describe, it } from "bun:test"
import { fixture } from "../fixtures/run"

describe("SoundMapSettings", () => {
  it("renders a readable selection for every trigger", () => fixture("sound-map-settings"))
})
