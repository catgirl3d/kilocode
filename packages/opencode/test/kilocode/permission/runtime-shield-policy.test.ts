import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { MemberPolicySchema } from "@kilocode/kilo-gateway/permission-policy"
import { describe, expect, spyOn } from "bun:test"
import { Effect, Exit, Fiber } from "effect"
import { Bus } from "../../../src/bus"
import * as Config from "../../../src/config/config"
import { AllowEverythingPermission } from "../../../src/kilocode/permission/allow-everything"
import * as ManagedContext from "../../../src/kilocode/permission/managed-context"
import type { PolicyState } from "../../../src/kilocode/permission/managed-context"
import { Permission } from "../../../src/permission"
import { Session } from "../../../src/session/session"
import { provideTmpdirInstance } from "../../fixture/fixture"
import contract from "../../../../kilo-gateway/test/fixtures/permission-policy-v2.json"
import { pollWithTimeout, testEffect } from "../../lib/effect"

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

function unrestrictedState(): PolicyState {
  const base = MemberPolicySchema.parse(contract.responses.find((item) => item.id === "shared-managed")?.data)
  if (!base.managed || !base.policy.agent_permissions) throw new Error("Expected a managed permission policy")
  const client = base.policy.client_configuration
    ? Object.fromEntries(Object.entries(base.policy.client_configuration).filter(([key]) => key !== "disable_auto_approve"))
    : undefined
  const policy = MemberPolicySchema.parse({
    ...base,
    policy: {
      ...base.policy,
      agent_permissions: {
        ...base.policy.agent_permissions,
        layers: base.policy.agent_permissions.layers.map((layer, index) =>
          index === 0 ? { ...layer, unrestricted_mode: "allow" } : layer,
        ),
      },
      ...(client && Object.keys(client).length > 0 ? { client_configuration: client } : {}),
    },
  })
  if (!policy.managed) throw new Error("Expected a managed permission policy")
  return {
    policy,
    status: "active",
    organization: policy.organization_id,
    scope: "scope",
    stamp: "stamp",
    unrestricted: true,
    expiresAt: Infinity,
    matchesBearer: () => true,
    locked: false,
  }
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

  it.live(
    "runtime shield releases pending automatic requests without persisting rules",
    () =>
      provideTmpdirInstance(
        () =>
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const permission = yield* Permission.Service
            const config = yield* Config.Service
            const session = yield* sessions.create({})
            const before = structuredClone((yield* config.getGlobal()).permission)
            const id = PermissionV1.ID.make("permission_shield_automatic")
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
            yield* pollWithTimeout(
              Effect.gen(function* () {
                return (yield* permission.list()).find((item) => item.id === id)
              }),
              "automatic permission request was not queued",
            )

            const enabled = yield* AllowEverythingPermission.effect({ enable: true, runtime: true })
            expect(enabled).toBe(true)
            expect(yield* permission.list()).toHaveLength(0)
            expect(Exit.isSuccess(yield* Fiber.await(pending))).toBe(true)
            expect((yield* config.getGlobal()).permission).toEqual(before)

            const disabled = yield* AllowEverythingPermission.effect({ enable: false, runtime: true })
            expect(disabled).toBe(true)
            const fresh = PermissionV1.ID.make("permission_shield_disabled")
            const waiting = yield* permission
              .ask({
                id: fresh,
                sessionID: session.id,
                permission: "bash",
                patterns: ["npm run typecheck"],
                metadata: {},
                always: [],
                ruleset: [],
              })
              .pipe(Effect.forkScoped)
            yield* pollWithTimeout(
              Effect.gen(function* () {
                return (yield* permission.list()).find((item) => item.id === fresh)
              }),
              "fresh permission request was not queued after runtime disable",
            )
            expect(yield* permission.list()).toHaveLength(1)
            yield* permission.reply({ requestID: fresh, reply: "reject" })
            expect(Exit.isFailure(yield* Fiber.await(waiting))).toBe(true)
          }).pipe(Effect.ensuring(AllowEverythingPermission.effect({ enable: false, runtime: true }).pipe(Effect.asVoid))),
        { git: true },
      ),
    { timeout: 20_000 },
  )

  it.live(
    "runtime shield leaves policy-required requests interactive and rejects machine replies",
    () =>
      provideTmpdirInstance(
        () =>
          Effect.gen(function* () {
            const policy = unrestrictedState()
            if (policy.status !== "active") throw new Error("Expected an active managed permission policy")
            const spy = spyOn(ManagedContext, "resolve").mockReturnValue(Effect.succeed(policy as never))
            yield* Effect.gen(function* () {
              const sessions = yield* Session.Service
              const permission = yield* Permission.Service
              const session = yield* sessions.create({})
              const id = PermissionV1.ID.make("permission_shield_managed")
              const pending = yield* permission
                .ask({
                  id,
                  sessionID: session.id,
                  permission: "external_directory",
                  patterns: ["/tmp/probe"],
                  metadata: {},
                  always: [],
                  ruleset: [],
                })
                .pipe(Effect.forkScoped)
              const request = yield* pollWithTimeout(
                Effect.gen(function* () {
                  return (yield* permission.list()).find((item) => item.id === id)
                }),
                "managed permission request was not queued",
              )
              expect(request.approval).toMatchObject({
                provenance: "organization_policy",
                capabilities: { automatic: false },
              })
              expect(request.approval?.revalidation).toEqual({ revision: policy.policy.revision })

              const enabled = yield* AllowEverythingPermission.effect({ enable: true, runtime: true })
              expect(enabled).toBe(true)
              expect(yield* permission.list()).toHaveLength(1)
              const replied = yield* permission.reply({ requestID: id, reply: "once" })
              expect(replied).toBe(false)
              expect((yield* permission.list()).some((item) => item.id === id)).toBe(true)
              yield* permission.reply({ requestID: id, reply: "reject" })
              expect(Exit.isFailure(yield* Fiber.await(pending))).toBe(true)

              const fresh = PermissionV1.ID.make("permission_shield_managed_fresh")
              const waiting = yield* permission
                .ask({
                  id: fresh,
                  sessionID: session.id,
                  permission: "external_directory",
                  patterns: ["/tmp/probe"],
                  metadata: {},
                  always: [],
                  ruleset: [],
                })
                .pipe(Effect.forkScoped)
              const next = yield* pollWithTimeout(
                Effect.gen(function* () {
                  return (yield* permission.list()).find((item) => item.id === fresh)
                }),
                "fresh managed permission request was not queued",
              )
              expect(next.approval).toMatchObject({
                provenance: "organization_policy",
                capabilities: { automatic: false },
              })
              expect(yield* permission.list()).toHaveLength(1)
              yield* permission.reply({ requestID: fresh, reply: "reject" })
              expect(Exit.isFailure(yield* Fiber.await(waiting))).toBe(true)
            }).pipe(
              Effect.ensuring(
                AllowEverythingPermission.effect({ enable: false, runtime: true }).pipe(
                  Effect.ensuring(Effect.sync(() => spy.mockRestore())),
                ),
              ),
            )
          }),
        { git: true },
      ),
    { timeout: 20_000 },
  )
})
