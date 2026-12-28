// A real CLI process with real config files: the personality text comes from the
// global config only, and the assertions read the captured request bodies.
import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { cliIt } from "../../lib/cli-process"

const BUILTIN = "pragmatic senior software engineer"

function bodies(hits: ReadonlyArray<{ body: Record<string, unknown> }>) {
  return hits.map((hit) => JSON.stringify(hit.body)).join("\n")
}

describe("personality text from the config over the real CLI process", () => {
  cliIt.live(
    "sends the personality from the global config instead of the built-in one",
    ({ llm, home, opencode }) =>
      Effect.gen(function* () {
        yield* llm.text("done")

        const config = path.join(home, ".config", "kilo", "kilo.json")
        yield* Effect.promise(() => mkdir(path.dirname(config), { recursive: true }))
        yield* Effect.promise(() => writeFile(config, JSON.stringify({ soul: "GLOBAL SOUL MARK" })))

        const result = yield* opencode.run("Say done.", { timeoutMs: 120_000 })
        opencode.expectExit(result, 0)

        const raw = bodies(yield* llm.hits)
        expect(raw).toContain("GLOBAL SOUL MARK")
        expect(raw).not.toContain(BUILTIN)
      }),
    60_000,
  )

  cliIt.live(
    "ignores a personality from the project config",
    ({ llm, home, opencode }) =>
      Effect.gen(function* () {
        yield* llm.text("done")

        // Project config is off by default in this harness, and the CLI takes the project directory from PWD.
        const project = path.join(home, "kilo.json")
        yield* Effect.promise(() =>
          writeFile(
            project,
            JSON.stringify({ soul: "PROJECT SOUL MARK", agent: { code: { prompt: "PROJECT MODE MARK" } } }),
          ),
        )

        const result = yield* opencode.run("Say done.", {
          env: { KILO_DISABLE_PROJECT_CONFIG: "0", PWD: home },
          timeoutMs: 120_000,
        })
        opencode.expectExit(result, 0)

        const raw = bodies(yield* llm.hits)
        // Control: the project config was loaded, so its agent prompt reached the request.
        expect(raw).toContain("PROJECT MODE MARK")
        expect(raw).toContain(BUILTIN)
        expect(raw).not.toContain("PROJECT SOUL MARK")
      }),
    60_000,
  )
})
