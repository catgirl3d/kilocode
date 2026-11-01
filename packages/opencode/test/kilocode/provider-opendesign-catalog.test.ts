import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { ModelsDev } from "../../src/provider/models"
import { it } from "../lib/effect"

const catalog = (scoped?: ModelsDev.Member) =>
  Effect.gen(function* () {
    const models = yield* ModelsDev.Service
    return yield* models.get(scoped)
  }).pipe(Effect.provide(AppNodeBuilder.build(ModelsDev.node)))

describe("OpenDesign in the provider catalog", () => {
  it.instance(
    "lists OpenDesign when Kilo is allowed but its catalog is unavailable",
    Effect.gen(function* () {
      const providers = yield* catalog({ status: "unavailable" })
      expect(providers.kilo).toBeUndefined()
      expect(providers.opendesign?.id).toBe("opendesign")
    }),
  )

  it.instance(
    "lists OpenDesign next to a loaded Kilo catalog",
    Effect.gen(function* () {
      const providers = yield* catalog({ status: "managed", stamp: "test", models: {} })
      expect(providers.kilo).toBeDefined()
      expect(providers.opendesign?.id).toBe("opendesign")
    }),
  )

  it.instance(
    "lists OpenDesign when Kilo is disabled",
    Effect.gen(function* () {
      const providers = yield* catalog()
      expect(providers.kilo).toBeUndefined()
      expect(providers.opendesign?.id).toBe("opendesign")
    }),
    { config: { disabled_providers: ["kilo"] } },
  )
})
