import { Cause, Effect, Exit } from "effect" // fork_change
import { MemoryReport } from "../capture/report" // fork_change
import { MemoryCapture } from "./capture"
import { MemoryInstance } from "./instance"
import { MemoryLog } from "./log"
import type { MemoryPorts } from "./ports"
import { MemoryService } from "./service"
import { MemoryTimers } from "./timers"
import { MemoryRedact } from "../capture/redact"

function brief(cause: Cause.Cause<unknown>) {
  const err = Cause.squash(cause)
  // fork_change start - keep failure formatting from masking the original cause
  const text = err instanceof Error ? err.message : typeof err === "string" ? err : "memory capture failed"
  return MemoryRedact.text(text).slice(0, 200)
  // fork_change end
}

function message(err: unknown) {
  // fork_change start - keep deferred failure logging safe
  const text = err instanceof Error ? err.message : typeof err === "string" ? err : "memory capture failed"
  return MemoryRedact.text(text).slice(0, 200)
  // fork_change end
}

export namespace MemoryTurn {
  export type Reason = "completed" | "error" | "interrupted"
  type Input = {
    root: string
    sessionID: string
    reason: Reason
    session: MemoryPorts.SessionPort
    model: MemoryPorts.ModelPort
    memoryModel?: string
    admit: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A | undefined, E, R>
  }

  function capture(input: Input, bypassInterval = false) {
    // fork_change start - turn-close and deferred captures share pending failure reporting
    // Clear when the run starts, under the session lock, not when the deferred flush is built.
    return input.admit(
      Effect.sync(() => MemoryReport.clear(input.sessionID)).pipe(
        Effect.andThen(
          MemoryCapture.turn({ ...input, reason: bypassInterval ? "completed" : input.reason, bypassInterval }),
        ),
        Effect.onExit((exit) => {
          if (Exit.isSuccess(exit)) return Effect.void
          return Effect.promise(async () => {
            try {
              if (Cause.hasInterruptsOnly(exit.cause)) {
                await MemoryReport.end({ sessionID: input.sessionID, status: "cancelled" })
                return
              }
              await MemoryReport.end({ sessionID: input.sessionID, status: "error", error: brief(exit.cause) })
            } catch (error) {
              MemoryLog.warn("memory capture report failed", { err: message(error) })
            }
          })
        }),
      ),
    )
    // fork_change end
  }

  function schedule(input: Input, memory: MemoryService.Interface, root: string) {
    MemoryTimers.cancel(input.sessionID)
    const run = MemoryInstance.bind(async () => {
      MemoryTimers.done(input.sessionID)
      void Effect.runPromise(
        memory.turnLock(input.sessionID).withPermits(1)(
          capture(input, true).pipe(
            // Timer callbacks run outside the caller's Effect environment, so carry the resolved service from close.
            Effect.provideService(MemoryService.Service, memory),
            Effect.catchCause((cause) => Effect.sync(() => MemoryCapture.report(cause))),
          ),
        ),
      )
        .catch((err) => MemoryLog.warn("memory idle flush failed", { err: message(err) }))
        .finally(() => memory.dropLock(input.sessionID))
    })
    MemoryTimers.set(input.sessionID, root, setTimeout(run, memory.idleSettle()))
  }

  export function open(input: { sessionID: string }) {
    MemoryTimers.cancel(input.sessionID)
  }

  export const close = Effect.fn("MemoryTurn.close")(function* (input: Input) {
    const memory = yield* MemoryService.Service
    yield* memory
      .turnLock(input.sessionID)
      .withPermits(1)(
        Effect.gen(function* () {
          const info = yield* input.session.get({ sessionID: input.sessionID }).pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() => {
                MemoryLog.warn("memory session lookup failed", { err: brief(cause) })
                return undefined
              }),
            ),
          )
          if (!info) return
          if (info.parentID) return
          const result = yield* capture(input).pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() => {
                MemoryCapture.report(cause)
                return undefined
              }),
            ),
          )
          if (result?.skipped && result.idleFlush) schedule(input, memory, result.root)
        }),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => MemoryLog.warn("memory turn-close hook failed", { err: brief(cause) })),
        ),
        // A deferred flush takes its own turnLock/dropLock pair when its timer fires.
        Effect.ensuring(Effect.sync(() => memory.dropLock(input.sessionID))),
      )
  })
}
