import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { NodeHttpServer } from "@effect/platform-node"
import { Database } from "@opencode-ai/core/database/database"
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/unstable/http"
import { HttpApi, HttpApiBuilder } from "effect/unstable/httpapi"
import { Auth } from "../../../src/auth"
import type { Config } from "../../../src/config/config"
import { TestConfig } from "../../fixture/config"
import { KiloGatewayApi, KiloGatewayPaths } from "../../../src/kilocode/server/httpapi/groups/kilo-gateway"
import { kiloGatewayHandlers } from "../../../src/kilocode/server/httpapi/handlers/kilo-gateway"
import { InstanceStore } from "../../../src/project/instance-store"
import { ModelCache } from "../../../src/provider/model-cache"
import { Session } from "../../../src/session/session"
import { Storage } from "../../../src/storage/storage"
import { Authorization } from "../../../src/server/routes/instance/httpapi/middleware/authorization"
import { InstanceContextMiddleware } from "../../../src/server/routes/instance/httpapi/middleware/instance-context"
import { schemaErrorLayer } from "../../../src/server/routes/instance/httpapi/middleware/schema-error"
import { EventV2Bridge } from "../../../src/event-v2-bridge"
import {
  WorkspaceRouteContext,
  WorkspaceRoutingMiddleware,
} from "../../../src/server/routes/instance/httpapi/middleware/workspace-routing"
import { testEffect } from "../../lib/effect"

const TestHttpApi = HttpApi.make("opencode-instance").addHttpApi(KiloGatewayApi)
const state: { info: Auth.Info | undefined; global: Config.Info } = {
  info: new Auth.Api({ type: "api", key: "test-token" }),
  global: {},
}
const auth = Layer.mock(Auth.Service)({
  get: () => Effect.sync(() => state.info),
})
const config = TestConfig.layer({
  getGlobal: () => Effect.sync(() => state.global),
})
const store = Layer.mock(InstanceStore.Service)({})
const cache = Layer.mock(ModelCache.Service)({})
const session = Layer.mock(Session.Service)({})
const storage = Layer.mock(Storage.Service)({})
const passthroughAuthorization = Layer.succeed(
  Authorization,
  Authorization.of((effect) => effect),
)
const passthroughInstanceContext = Layer.succeed(
  InstanceContextMiddleware,
  InstanceContextMiddleware.of((effect) => effect),
)
const testWorkspaceRouting = Layer.succeed(
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingMiddleware.of((effect) =>
    effect.pipe(Effect.provideService(WorkspaceRouteContext, WorkspaceRouteContext.of({ directory: process.cwd() }))),
  ),
)
const layer = HttpRouter.serve(
  HttpApiBuilder.layer(TestHttpApi).pipe(
    Layer.provide(kiloGatewayHandlers),
    Layer.provide(schemaErrorLayer),
    Layer.provide([
      passthroughAuthorization,
      passthroughInstanceContext,
      testWorkspaceRouting,
      auth,
      config,
      store,
      cache,
      session,
      AppNodeBuilder.build(EventV2Bridge.node),
    ]),
    Layer.provide(AppNodeBuilder.build(Database.node)),
    Layer.provide(storage),
  ),
  { disableListenLog: true, disableLogger: true },
).pipe(Layer.provideMerge(NodeHttpServer.layerTest))
const it = testEffect(layer)

function stub(run: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  // These tests run sequentially; scope the process-global override and delegate in-process server traffic.
  const original = globalThis.fetch
  const fetch: typeof globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
      if (url.startsWith("http://127.0.0.1:") && headers.get("authorization") !== "Bearer test-token") {
        return original(input, init)
      }
      return run(url, init)
    },
    { preconnect: original.preconnect },
  )
  return Effect.acquireRelease(
    Effect.sync(() => {
      globalThis.fetch = fetch
    }),
    () =>
      Effect.sync(() => {
        globalThis.fetch = original
      }),
  )
}

function post(path: string, body: Record<string, unknown>) {
  return HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJson(body), Effect.flatMap(HttpClient.execute))
}

// Synthetic only: shaped like a provider key so the detector recognizes it, belongs to no provider.
const KEY = ["sk", "test".repeat(6)].join("-")
const MARK = "[redacted]"
const stream = () =>
  new Response('data: {"choices":[{"text":"ok"}]}\n\n', {
    headers: { "content-type": "text/event-stream" },
  })

function policy(value: boolean) {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const previous = state.global
      state.global = { experimental: { redact_secrets: value } }
      return previous
    }),
    (previous) =>
      Effect.sync(() => {
        state.global = previous
      }),
  )
}

function fetchSpy() {
  const calls: { url: string; init?: RequestInit }[] = []
  const effect = stub((url, init) => {
    calls.push({ url, init })
    return stream()
  })
  return { calls, effect }
}

describe("fim outbound access key redaction", () => {
  for (const [name, body] of [
    [
      "prefix",
      {
        prefix: `const helper = "${KEY}"\nconst value = `,
        suffix: "\n",
      },
    ],
    [
      "suffix",
      {
        prefix: "const value = ",
        suffix: `\n// ${KEY}`,
      },
    ],
    [
      "mistral prefix without fallback",
      {
        prefix: `const helper = "${KEY}"\nconst value = `,
        suffix: "\n",
        provider: "mistral",
        model: "codestral-2508",
      },
    ],
  ] as const) {
    it.live(`fim returns an empty stream and never fetches when redaction is on: ${name}`, () =>
      Effect.gen(function* () {
        yield* policy(true)
        const spy = fetchSpy()
        yield* spy.effect

        const response = yield* post(KiloGatewayPaths.fim, body)

        expect(response.status).toBe(200)
        expect(response.headers["content-type"]).toContain("text/event-stream")
        expect(yield* response.text).toBe("")
        expect(spy.calls).toHaveLength(0)
      }),
    )
  }

  it.live("fim still requests the provider for a clean prefix", () =>
    Effect.gen(function* () {
      yield* policy(true)
      const spy = fetchSpy()
      yield* spy.effect

      const response = yield* post(KiloGatewayPaths.fim, {
        prefix: "const value = ",
        suffix: "\n",
        provider: "mistral",
        model: "codestral-2508",
      })
      expect(response.status).toBe(200)
      expect(spy.calls).toHaveLength(1)
    }),
  )

  it.live("fim sends the original text when redaction is disabled", () =>
    Effect.gen(function* () {
      yield* policy(false)
      const spy = fetchSpy()
      yield* spy.effect

      const response = yield* post(KiloGatewayPaths.fim, {
        prefix: `const helper = "${KEY}"\nconst value = `,
        suffix: "\n",
        provider: "mistral",
        model: "codestral-2508",
      })

      expect(response.status).toBe(200)
      expect(spy.calls).toHaveLength(1)
      const sent = JSON.parse(String(spy.calls[0]?.init?.body)) as { prompt: string }
      expect(sent.prompt).toContain(KEY)
      expect(sent.prompt).not.toContain(MARK)
    }),
  )
})
