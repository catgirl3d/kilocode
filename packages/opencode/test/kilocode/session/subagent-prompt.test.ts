import { SessionID } from "@/session/schema"
import { expect } from "bun:test"
import { Effect, Fiber, Schema } from "effect"
import { TestInstance } from "../../fixture/fixture"
import { pollWithTimeout, testEffect } from "../../lib/effect"
import { httpApiLayer, requestInDirectory } from "../../server/httpapi-layer"
import { HttpServer } from "effect/unstable/http"
import { createKiloClient } from "@kilocode/sdk/v2"

const it = testEffect(httpApiLayer)

const choice = { providerID: "openai", modelID: "gpt-5" }
const goal = { text: "ship it", status: "paused", active: false }

// Persisted prompts need model metadata even though this test never requests inference.
const config = {
  model: "test/model",
  enabled_providers: ["test"],
  provider: {
    test: {
      npm: "@ai-sdk/openai-compatible",
      options: { baseURL: "http://127.0.0.1:0", apiKey: "test-key" },
      models: { model: { name: "Test", limit: { context: 100000, output: 10000 } } },
    },
  },
}

const check = () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    const request = (route: string, method: string, body: object) =>
      requestInDirectory(route, instance.directory, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    const created = yield* request("/session", "POST", {})
    expect(created.status).toBe(200)
    const id = Schema.decodeUnknownSync(Schema.Struct({ id: SessionID }))(yield* created.json).id

    const metadata = () =>
      requestInDirectory(`/session/${id}`, instance.directory).pipe(
        Effect.flatMap((res) => res.json),
        Effect.map((info) => (info as { metadata?: Record<string, unknown> }).metadata),
      )
    const send = (body: object, route = "message") =>
      request(`/session/${id}/${route}`, "POST", { noReply: true, parts: [{ type: "text", text: "hello" }], ...body })

    const patched = yield* request(`/session/${id}`, "PATCH", { metadata: { "kilo.goal": goal, other: 1 } })
    expect(patched.status).toBe(200)

    // A prompt without the field leaves the session untouched.
    expect((yield* send({})).status).toBe(200)
    expect(yield* metadata()).toEqual({ "kilo.goal": goal, other: 1 })

    // A model stores the choice next to the existing metadata.
    expect((yield* send({ subagent: choice })).status).toBe(200)
    expect(yield* metadata()).toEqual({ "kilo.goal": goal, other: 1, "kilo.subagent": choice })

    // Omitting the field keeps the stored choice.
    expect((yield* send({})).status).toBe(200)
    expect(yield* metadata()).toEqual({ "kilo.goal": goal, other: 1, "kilo.subagent": choice })

    // A different model replaces it.
    const next = { providerID: "anthropic", modelID: "sonnet" }
    expect((yield* send({ subagent: next })).status).toBe(200)
    expect((yield* metadata())?.["kilo.subagent"]).toEqual(next)

    // null returns the session to the Settings default and removes only its own key.
    expect((yield* send({ subagent: null })).status).toBe(200)
    expect(yield* metadata()).toEqual({ "kilo.goal": goal, other: 1 })

    // null on a session without a choice changes nothing.
    expect((yield* send({ subagent: null })).status).toBe(200)
    expect(yield* metadata()).toEqual({ "kilo.goal": goal, other: 1 })

    // The async route shares the same admission path.
    expect((yield* send({ subagent: choice }, "prompt_async")).status).toBe(204)
    yield* pollWithTimeout(
      metadata().pipe(Effect.map((value) => (value?.["kilo.subagent"] ? value : undefined))),
      "prompt_async did not store the subagent choice",
    )
    expect(yield* metadata()).toEqual({ "kilo.goal": goal, other: 1, "kilo.subagent": choice })

    // A malformed choice is rejected before it reaches the session.
    expect((yield* send({ subagent: "openai/gpt-5" })).status).toBe(400)
    expect((yield* send({ subagent: { providerID: "openai" } })).status).toBe(400)
    expect((yield* metadata())?.["kilo.subagent"]).toEqual(choice)
  })

it.instance("stores, keeps and clears the session subagent choice from prompts", check, { config }, 30_000)

const commandConfig = { ...config, command: { ping: { template: "ping" } } }

const checkCommand = () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    const request = (route: string, method: string, body: object) =>
      requestInDirectory(route, instance.directory, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    const created = yield* request("/session", "POST", {})
    expect(created.status).toBe(200)
    const id = Schema.decodeUnknownSync(Schema.Struct({ id: SessionID }))(yield* created.json).id

    const metadata = () =>
      requestInDirectory(`/session/${id}`, instance.directory).pipe(
        Effect.flatMap((res) => res.json),
        Effect.map((info) => (info as { metadata?: Record<string, unknown> }).metadata),
      )
    const ping = (body: object) =>
      request(`/session/${id}/command`, "POST", { command: "ping", arguments: "", ...body })

    // A malformed choice is rejected before it reaches the session.
    expect((yield* ping({ subagent: "openai/gpt-5" })).status).toBe(400)
    expect((yield* metadata())?.["kilo.subagent"]).toBeUndefined()

    // A valid choice is stored. No model answers here, so the command's turn never finishes.
    const fiber = yield* ping({ subagent: choice }).pipe(Effect.forkChild)
    yield* pollWithTimeout(
      metadata().pipe(Effect.map((value) => (value?.["kilo.subagent"] ? value : undefined))),
      "command did not store the subagent choice",
    )
    expect((yield* metadata())?.["kilo.subagent"]).toEqual(choice)

    yield* request(`/session/${id}/abort`, "POST", {})
    yield* Fiber.interrupt(fiber)

    // Starting a goal stores the choice too, on a fresh session.
    const other = yield* request("/session", "POST", {})
    expect(other.status).toBe(200)
    const goalID = Schema.decodeUnknownSync(Schema.Struct({ id: SessionID }))(yield* other.json).id
    const stored = () =>
      requestInDirectory(`/session/${goalID}`, instance.directory).pipe(
        Effect.flatMap((res) => res.json),
        Effect.map((info) => (info as { metadata?: Record<string, unknown> }).metadata),
      )
    const goal = yield* request(`/session/${goalID}/command`, "POST", {
      command: "goal",
      arguments: "-- ship it",
      subagent: choice,
    }).pipe(Effect.forkChild)
    yield* pollWithTimeout(
      stored().pipe(Effect.map((value) => (value?.["kilo.subagent"] ? value : undefined))),
      "goal did not store the subagent choice",
    )
    expect((yield* stored())?.["kilo.subagent"]).toEqual(choice)
    yield* request(`/session/${goalID}/command`, "POST", { command: "goal", arguments: "clear" })
    yield* request(`/session/${goalID}/abort`, "POST", {})
    yield* Fiber.interrupt(goal)
  })

it.instance("stores and rejects subagent choices from commands", checkCommand, { config: commandConfig }, 30_000)

// The generated SDK client talks to the real served routes over HTTP, so a
// body key missing from the SDK or the route drops the choice here.
const checkSdk = () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    const address = yield* HttpServer.HttpServer.use((server) =>
      Effect.succeed(HttpServer.formatAddress(server.address)),
    )
    const sdk = createKiloClient({ baseUrl: address, directory: instance.directory })
    const created = yield* Effect.promise(() => sdk.session.create({}, { throwOnError: true }))
    const id = created.data.id
    const metadata = () =>
      Effect.promise(() => sdk.session.get({ sessionID: id }, { throwOnError: true })).pipe(
        Effect.map((res) => (res.data as { metadata?: Record<string, unknown> }).metadata),
      )
    const parts = [{ type: "text" as const, text: "hello" }]

    // prompt_async with a model stores it.
    const queued = yield* Effect.promise(() =>
      sdk.session.promptAsync({ sessionID: id, noReply: true, parts, subagent: choice }),
    )
    expect(queued.response?.status).toBe(204)
    yield* pollWithTimeout(
      metadata().pipe(Effect.map((value) => (value?.["kilo.subagent"] ? value : undefined))),
      "prompt_async through the SDK did not store the choice",
    )
    expect((yield* metadata())?.["kilo.subagent"]).toEqual(choice)

    // A synchronous prompt with null clears it; the SDK must send the null, not drop it.
    const cleared = yield* Effect.promise(() =>
      sdk.session.prompt({ sessionID: id, noReply: true, parts, subagent: null }),
    )
    expect(cleared.response?.status).toBe(200)
    expect((yield* metadata())?.["kilo.subagent"]).toBeUndefined()

    // A command through the SDK stores it before its turn runs; the turn is aborted because no model answers here.
    const command = yield* Effect.promise(() =>
      sdk.session.command({ sessionID: id, command: "ping", arguments: "", subagent: choice }),
    ).pipe(Effect.forkChild)
    yield* pollWithTimeout(
      metadata().pipe(Effect.map((value) => (value?.["kilo.subagent"] ? value : undefined))),
      "command through the SDK did not store the choice",
    )
    expect((yield* metadata())?.["kilo.subagent"]).toEqual(choice)
    yield* Effect.promise(() => sdk.session.abort({ sessionID: id }))
    yield* Fiber.interrupt(command)
  })

it.instance("the SDK client carries the choice to the real routes", checkSdk, { config: commandConfig }, 30_000)
