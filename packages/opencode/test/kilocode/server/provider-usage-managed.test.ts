import { afterEach, describe, expect } from "bun:test"
import { ConfigProvider, Effect, Layer } from "effect"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import { disposeAllInstances, TestInstance } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"
import { httpApiLayer, requestInDirectory } from "../../server/httpapi-layer"

const password = "usage-test"
const auth = { Authorization: `Basic ${Buffer.from(`kilo:${password}`).toString("base64")}` }

const it = testEffect(
  httpApiLayer.pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          KILO_SERVER_PASSWORD: password,
          KILO_EXPERIMENTAL_DISABLE_FILEWATCHER: "true",
        }),
      ),
    ),
  ),
)

afterEach(async () => {
  await disposeAllInstances()
})

describe("provider usage in managed Kilo account mode", () => {
  it.instance("serves provider usage instead of refusing the route", () =>
    Effect.gen(function* () {
      expect(usesManagedKiloAccount()).toBe(true)
      const test = yield* TestInstance
      const read = yield* requestInDirectory("/kilocode/provider-usage", test.directory, { headers: auth })
      const body = yield* read.json
      expect(read.status, JSON.stringify(body)).toBe(200)
      const items = typeof body === "object" && body !== null && "items" in body ? body.items : undefined
      expect(Array.isArray(items)).toBe(true)
    }),
  )

  it.instance("refreshes provider usage instead of refusing the route", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const refresh = yield* requestInDirectory("/kilocode/provider-usage/refresh", test.directory, {
        method: "POST",
        headers: auth,
      })
      const body = yield* refresh.json
      expect(refresh.status, JSON.stringify(body)).toBe(200)
      const items = typeof body === "object" && body !== null && "items" in body ? body.items : undefined
      expect(Array.isArray(items)).toBe(true)
    }),
  )
})
