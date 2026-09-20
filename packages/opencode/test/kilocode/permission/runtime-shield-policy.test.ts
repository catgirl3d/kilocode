import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { describe, expect, spyOn } from "bun:test"
import { Effect, Exit, Fiber } from "effect"
import { Bus } from "../../../src/bus"
import * as Config from "../../../src/config/config"
import { AllowEverythingPermission } from "../../../src/kilocode/permission/allow-everything"
import * as ManagedContext from "../../../src/kilocode/permission/managed-context"
import { Permission } from "../../../src/permission"
import { Session } from "../../../src/session/session"
import { provideTmpdirInstance } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Permission.node,
      Config.node,
      Session.node,
      SessionProjector.node,
      Bus.node,
      CrossSpawnSpawner.node,
    ]),
  ),
)

// An organization policy that disables auto-approve.
const denying = {
  status: "active",
  organization: "org",
  unrestricted: false,
  policy: { revision: 1, policy: { client_configuration: { disable_auto_approve: true } } },
}

describe("runtime shield under organization policy", () => {
  it.live(
    "a denying policy refuses the runtime shield and leaves it off",
    () =>
      provideTmpdirInstance(
        () =>
          Effect.gen(function* () {
            const spy = spyOn(ManagedContext, "resolve").mockReturnValue(Effect.succeed(denying as never))
            const enabled = yield* AllowEverythingPermission.effect({ enable: true, runtime: true }).pipe(
              Effect.ensuring(Effect.sync(() => spy.mockRestore())),
            )
            expect(enabled).toBe(false)

            // With the policy lifted, a request still waits for a reply: the refused call left the shield off.
            const sessions = yield* Session.Service
            const permission = yield* Permission.Service
            const session = yield* sessions.create({})
            const id = PermissionV1.ID.make("permission_shield_refused")
            const pending = yield* permission
              .ask({
                id,
                sessionID: session.id,
                permission: "bash",
                patterns: ["npm run typecheck"],
                metadata: {},
                always: [],
                ruleset: [],
              })
              .pipe(Effect.forkScoped)
            for (let i = 0; i < 100 && (yield* permission.list()).length === 0; i++) yield* Effect.sleep("10 millis")
            expect(yield* permission.list()).toHaveLength(1)
            yield* permission.reply({ requestID: id, reply: "reject" })
            expect(Exit.isFailure(yield* Fiber.await(pending))).toBe(true)
          }),
        { git: true },
      ),
    { timeout: 15_000 },
  )
})
