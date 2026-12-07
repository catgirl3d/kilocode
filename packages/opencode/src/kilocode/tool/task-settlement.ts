// fork_change - new file
import { Effect } from "effect"
import { Bus } from "@/bus"
import { Instance } from "@/kilocode/instance"
import { KiloSessionEvent } from "@/kilocode/session/event"
import type { SessionID } from "@/session/schema"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "kilocode-task-settlement" })

export type Input = {
  sessionID: SessionID
  status: string
  startedAt: number
}

function terminal(status: string): "completed" | "error" | "cancelled" | undefined {
  if (status === "completed" || status === "error" || status === "cancelled") return status
  return undefined
}

export const publish = (input: Input) => {
  const status = terminal(input.status)
  if (!status) return Effect.void
  return Effect.promise(() => Bus.publish(Instance.current, KiloSessionEvent.TaskSettled, { ...input, status })).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() => log.warn("failed to publish task settlement", { cause, sessionID: input.sessionID })),
    ),
  )
}
