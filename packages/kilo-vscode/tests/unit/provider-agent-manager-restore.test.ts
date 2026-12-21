import { describe, it } from "bun:test"
import { fixture } from "../fixtures/run"

describe("ProviderProvider Agent Manager restore", () => {
  it("waits for the applied restored transcript before requesting providers", () =>
    fixture("provider-agent-manager-restore"))
})
