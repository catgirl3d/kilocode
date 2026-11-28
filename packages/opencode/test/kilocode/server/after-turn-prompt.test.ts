import { afterEach, describe, expect } from "bun:test"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { Deferred, Effect, Layer } from "effect"
import { HttpServer } from "effect/unstable/http"
import { createKiloClient, type EventSubscribeResponse } from "@kilocode/sdk/v2"
import { KiloSessionEvent } from "../../../src/kilocode/session/event"
import { MessageID } from "../../../src/session/schema"
import { InstanceBootstrap } from "../../../src/project/bootstrap"
import { InstanceStore } from "../../../src/project/instance-store"
import { Session } from "../../../src/session/session"
import { SessionStatus } from "../../../src/session/status"
import { tmpdirScoped } from "../../fixture/fixture"
import { resetDatabase } from "../../fixture/db"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../../lib/effect"
import { TestLLMServer } from "../../lib/llm-server"
import { testProviderConfig } from "../../lib/test-provider"
import { httpApiLayer } from "../../server/httpapi-layer"

const noopBootstrapLayer = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
const appLayer = AppNodeBuilder.build(
  LayerNode.group([
    FSUtil.node,
    CrossSpawnSpawner.node,
    InstanceStore.node,
    Database.node,
    Session.node,
    SessionStatus.node,
  ]),
  [[InstanceStore.bootstrapNode, noopBootstrapLayer]],
)
const it = testEffect(Layer.mergeAll(appLayer, httpApiLayer))

const model = { providerID: "test", modelID: "test-model" }
const agent = "build"

function client(directory: string) {
  return HttpServer.HttpServer.use((server) =>
    Effect.sync(() =>
      createKiloClient({
        baseUrl: HttpServer.formatAddress(server.address),
        directory,
      }),
    ),
  )
}

type QueueEvent = Extract<EventSubscribeResponse, { type: "session.queue.changed" }>
type CloseEvent = Extract<EventSubscribeResponse, { type: "session.turn.close" }>

const isQueue = (event: EventSubscribeResponse): event is QueueEvent =>
  event.type === KiloSessionEvent.QueueChanged.type
const isClose = (event: EventSubscribeResponse): event is CloseEvent => event.type === KiloSessionEvent.TurnClose.type

afterEach(async () => {
  await resetDatabase()
})

describe("afterTurn prompt HTTP lifecycle", () => {
  it.live(
    "runs once after the active turn closes without superseding it",
    () =>
      Effect.gen(function* () {
        const llm = yield* TestLLMServer
        const directory = yield* tmpdirScoped({ config: () => testProviderConfig(llm.url) })
        const sdk = yield* client(directory)
        const gate = Promise.withResolvers<void>()
        yield* Effect.addFinalizer(() => Effect.sync(() => gate.resolve()))
        yield* llm.hold("first answer", gate.promise)
        yield* llm.text("second answer")

        const created = yield* Effect.promise(() => sdk.session.create({ title: "after turn" }, { throwOnError: true }))
        const sessionID = created.data.id
        const first = MessageID.ascending()
        const second = MessageID.ascending()

        const events: EventSubscribeResponse[] = []
        const controller = new AbortController()
        const stream = yield* Effect.promise(() =>
          sdk.event.subscribe(undefined, { signal: controller.signal, sseMaxRetryAttempts: 1 }),
        )
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            controller.abort()
            await stream.stream.return?.(undefined).catch(() => undefined)
          }).pipe(Effect.ignore),
        )
        const ready = yield* Deferred.make<void>()
        const settled = yield* Deferred.make<void>()
        yield* Effect.promise(async () => {
          try {
            for await (const event of stream.stream) {
              events.push(event)
              if (event.type === "server.connected") Deferred.doneUnsafe(ready, Effect.void)
              if (isClose(event) && event.properties.sessionID === sessionID) {
                const closes = events.filter(
                  (item): item is CloseEvent => isClose(item) && item.properties.sessionID === sessionID,
                )
                if (closes.length >= 2 || event.properties.reason !== "completed") {
                  Deferred.doneUnsafe(settled, Effect.void)
                  return
                }
              }
            }
          } catch (error) {
            if (!controller.signal.aborted) throw error
          }
        }).pipe(Effect.forkScoped)
        yield* awaitWithTimeout(Deferred.await(ready), "event stream did not connect", "5 seconds")

        yield* Effect.promise(() =>
          sdk.session.promptAsync(
            {
              sessionID,
              messageID: first,
              agent,
              model,
              parts: [{ type: "text", text: "first question" }],
            },
            { throwOnError: true },
          ),
        )
        yield* awaitWithTimeout(llm.wait(1), "first prompt never reached the fake model", "10 seconds")
        expect(yield* llm.calls).toBe(1)

        yield* Effect.promise(() =>
          sdk.session.promptAsync(
            {
              sessionID,
              messageID: second,
              agent,
              model,
              afterTurn: true,
              parts: [{ type: "text", text: "second question" }],
            },
            { throwOnError: true },
          ),
        )

        const queued = yield* pollWithTimeout(
          Effect.sync(() =>
            events.find(
              (event): event is QueueEvent =>
                isQueue(event) && event.properties.sessionID === sessionID && event.properties.queued.includes(second),
            ),
          ),
          "second prompt never appeared in session.queue.changed",
          "10 seconds",
        )
        expect(queued.properties.queued).toEqual([second])
        expect(yield* llm.calls).toBe(1)
        expect(
          events.filter((event): event is CloseEvent => isClose(event) && event.properties.sessionID === sessionID),
        ).toEqual([])

        gate.resolve()

        const close = yield* pollWithTimeout(
          Effect.sync(() =>
            events.find((event): event is CloseEvent => isClose(event) && event.properties.sessionID === sessionID),
          ),
          "the active turn never closed",
          "10 seconds",
        )
        yield* awaitWithTimeout(Deferred.await(settled), "the turn lifecycle never settled", "10 seconds")
        expect(close.properties.reason).toBe("completed")

        const queuedIndex = events.indexOf(queued)
        const closeIndex = events.indexOf(close)
        const started = events.findIndex(
          (event, position) =>
            position > queuedIndex &&
            isQueue(event) &&
            event.properties.sessionID === sessionID &&
            !event.properties.queued.includes(second),
        )
        expect(started).toBeGreaterThan(closeIndex)

        const closes = events.filter(
          (event): event is CloseEvent => isClose(event) && event.properties.sessionID === sessionID,
        )
        expect(closes.map((event) => event.properties.reason)).toEqual(["completed", "completed"])

        const messages = yield* pollWithTimeout(
          Effect.promise(() => sdk.session.messages({ sessionID }, { throwOnError: true })).pipe(
            Effect.map((result) => {
              const list = result.data ?? []
              return list.some(
                (item) =>
                  item.info.role === "assistant" && item.info.parentID === second && item.info.finish === "stop",
              )
                ? list
                : undefined
            }),
          ),
          "the afterTurn prompt never produced an assistant reply",
          "15 seconds",
        )
        yield* awaitWithTimeout(llm.wait(2), "the afterTurn prompt never reached the fake model", "15 seconds")
        expect(yield* llm.calls).toBe(2)

        const infos = messages.map((item) => item.info)
        const users = infos.filter((info) => info.role === "user")
        const assistants = infos.filter((info) => info.role === "assistant")
        expect(users.map((info) => info.id)).toEqual([first, second])
        expect(assistants.filter((info) => info.parentID === first)).toHaveLength(1)
        expect(assistants.filter((info) => info.parentID === second)).toHaveLength(1)
        expect(assistants.map((info) => info.finish)).toEqual(["stop", "stop"])

        const input = JSON.stringify((yield* llm.inputs).at(-1))
        expect(input).toContain("second question")

        const drained = yield* pollWithTimeout(
          Effect.sync(() => {
            const queue = events
              .filter((event): event is QueueEvent => isQueue(event) && event.properties.sessionID === sessionID)
              .at(-1)
            return queue && queue.properties.queued.length === 0 ? queue : undefined
          }),
          "the queued prompt never drained from the waiting list",
          "10 seconds",
        )
        expect(drained.properties.queued).toEqual([])
      }).pipe(Effect.provide(TestLLMServer.layer)),
    60_000,
  )
})
