import { describe, expect, test } from "bun:test"
import { Effect, Layer, Queue } from "effect"
import { Bus } from "@/bus"
import { InstanceState } from "@/effect/instance-state"
import { InstanceRef } from "@/effect/instance-ref"
import { KiloSessionEvent } from "@/kilocode/session/event"
import * as KiloTaskSettlement from "@/kilocode/tool/task-settlement"
import type { InstanceContext } from "@/kilocode/instance"
import { SessionID } from "@/session/schema"
import { KiloTask } from "../../src/kilocode/tool/task"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.empty)

describe("KiloTask settlement claim", () => {
  it.instance("claims a job settlement only once per instance", () =>
    Effect.gen(function* () {
      const delivered = yield* KiloTask.makeSettlementState
      expect(yield* KiloTask.claimSettlement(delivered, "job_x", 1)).toBe(true)
      expect(yield* KiloTask.claimSettlement(delivered, "job_x", 1)).toBe(false)
    }),
  )

  it.instance("bounds the settlement claim set", () =>
    Effect.gen(function* () {
      const delivered = yield* KiloTask.makeSettlementState
      for (let index = 0; index < 2_100; index++) {
        expect(yield* KiloTask.claimSettlement(delivered, "job", index)).toBe(true)
      }
      expect(yield* InstanceState.use(delivered, (set) => set.size)).toBe(2_048)
    }),
  )

  it.instance("claims event and delivery independently", () =>
    Effect.gen(function* () {
      const delivered = yield* KiloTask.makeSettlementState
      expect(yield* KiloTask.claimSettlement(delivered, "job_x", 1, "event")).toBe(true)
      expect(yield* KiloTask.claimSettlement(delivered, "job_x", 1, "delivery")).toBe(true)
      expect(yield* KiloTask.claimSettlement(delivered, "job_x", 1, "event")).toBe(false)
      expect(yield* KiloTask.claimSettlement(delivered, "job_x", 1, "delivery")).toBe(false)
    }),
  )

  it.instance("claims a resumed run of the same task as a new settlement", () =>
    Effect.gen(function* () {
      const delivered = yield* KiloTask.makeSettlementState
      expect(yield* KiloTask.claimSettlement(delivered, "job_x", 1)).toBe(true)
      expect(yield* KiloTask.claimSettlement(delivered, "job_x", 2)).toBe(true)
    }),
  )
})

test("publishes only terminal task settlements", async () => {
  const ctx = {
    directory: process.cwd(),
    worktree: process.cwd(),
    project: {},
  } as InstanceContext
  const input = {
    sessionID: SessionID.make("ses_child"),
    startedAt: 1,
  }

  const seen = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<{ status: string; startedAt: number }>()
        const off = Bus.subscribe(KiloSessionEvent.TaskSettled, (event) =>
          Queue.offerUnsafe(queue, { status: event.properties.status, startedAt: event.properties.startedAt }),
        )
        yield* Effect.addFinalizer(() => Effect.sync(off))
        yield* KiloTaskSettlement.publish({ ...input, status: "running", startedAt: 0 })
        yield* KiloTaskSettlement.publish({ ...input, status: "completed" })
        yield* KiloTaskSettlement.publish({ ...input, status: "cancelled", startedAt: 2 })
        return [
          yield* Queue.take(queue).pipe(Effect.timeout("2 seconds")),
          yield* Queue.take(queue).pipe(Effect.timeout("2 seconds")),
        ]
      }),
    ).pipe(Effect.provideService(InstanceRef, ctx)),
  )

  expect(seen).toEqual([
    { status: "completed", startedAt: 1 },
    { status: "cancelled", startedAt: 2 },
  ])
})
