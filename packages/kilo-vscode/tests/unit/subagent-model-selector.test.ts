import { it } from "bun:test"
import { fixture } from "../fixtures/run"

it(
  "renders the subagent model quick selector and keeps its choice per session without writing config",
  () => fixture("subagent-model-selector"),
  90_000,
)
