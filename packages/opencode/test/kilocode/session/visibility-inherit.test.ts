import { describe, expect, spyOn } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { Effect } from "effect"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import * as ManagedPermission from "@/kilocode/permission/managed-context"
import * as Visibility from "@/kilocode/session/visibility"
import { Session } from "@/session/session"
import { Storage } from "@/storage/storage"
import { testEffect } from "../../lib/effect"

const it = testEffect(
  LayerNode.compile(LayerNode.group([Session.node, Database.node, Storage.node, Auth.node, Config.node])),
)

const org = "00000000-0000-4000-8000-000000000001"

// A child whose parent has no visibility record, as sessions created before records existed.
const verdict = (capture: string | null) =>
  Effect.suspend(() => {
    const spy = spyOn(ManagedPermission, "sessionOrganization").mockReturnValue(Effect.succeed(capture))
    return Effect.gen(function* () {
      const sessions = yield* Session.Service
      const storage = yield* Storage.Service
      const auth = yield* Auth.Service
      const cfg = yield* Config.Service
      const parent = yield* sessions.create({ title: "parent" })
      yield* Visibility.forget(storage, parent.id)
      const child = yield* sessions.create({ title: "child", parentID: parent.id })
      return yield* Visibility.forSessions([parent.id, child.id], storage, auth, cfg)
    }).pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())))
  })

describe("SessionVisibility inheritance", () => {
  it.instance("a child of a session without a record stays visible for a personal account", () =>
    Effect.gen(function* () {
      expect(yield* verdict(null)).toEqual({ status: "visible" })
    }),
  )

  it.instance("a child of a session without a record stays unavailable for an organization account", () =>
    Effect.gen(function* () {
      expect(yield* verdict(org)).toEqual({ status: "unavailable" })
    }),
  )
})
