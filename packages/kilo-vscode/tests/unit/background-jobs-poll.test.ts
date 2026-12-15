import { it } from "bun:test"
import { fixture } from "../fixtures/run"

it(
  "polls background jobs only for a local session on a live connection",
  () => fixture("background-jobs-poll"),
  120_000,
)
