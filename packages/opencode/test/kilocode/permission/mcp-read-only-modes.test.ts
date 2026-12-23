import { expect, spyOn } from "bun:test"
import { Effect, Exit, Fiber } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { MemberPolicySchema } from "@kilocode/kilo-gateway/permission-policy"
import { Agent } from "@/agent/agent"
import * as Config from "@/config/config"
import { AllowEverythingPermission } from "@/kilocode/permission/allow-everything"
import * as ManagedContext from "@/kilocode/permission/managed-context"
import { KiloSessionPrompt } from "@/kilocode/session/prompt"
import { Permission } from "@/permission"
import { Session } from "@/session/session"
import { pollWithTimeout, testEffect } from "../../lib/effect"

const it = testEffect(
  LayerNode.compile(LayerNode.group([Agent.node, Permission.node, Config.node, Session.node, SessionProjector.node])),
)

const mcp = { docs: { type: "local" as const, command: ["docs-mcp"], on_demand: true } }
const shield = AllowEverythingPermission.effect({ enable: true, runtime: true })

/** The request `mcp` makes before it connects a server, through the same path as a chat. */
const connect = Effect.fnUntraced(function* (name: string) {
  const permission = yield* Permission.Service
  const agents = yield* Agent.Service
  const sessions = yield* Session.Service
  const session = yield* sessions.create({})
  const agent = yield* agents.get(name)
  if (!agent) throw new Error(`Missing agent ${name}`)
  return yield* KiloSessionPrompt.askPermission({
    permission,
    agents,
    sessions,
    agent,
    session,
    request: { sessionID: session.id, permission: "mcp", patterns: ["docs"], always: ["docs"], metadata: {} },
  })
})

const pending = Effect.gen(function* () {
  const permission = yield* Permission.Service
  return yield* pollWithTimeout(
    permission.list().pipe(Effect.map((items) => items.at(0))),
    "the connect question did not arrive",
    "5 seconds",
  )
})

const managed = (policy: Record<string, unknown>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const parsed = MemberPolicySchema.parse({
        schema_version: 2,
        organization_id: "9d278969-5453-4ae3-a51f-a8d2274a7b56",
        managed: true,
        revision: 1,
        max_age_seconds: 300,
        policy,
      })
      if (!parsed.managed) throw new Error("Expected a managed policy")
      return spyOn(ManagedContext, "resolve").mockReturnValue(
        Effect.succeed({
          policy: parsed,
          status: "active",
          organization: parsed.organization_id,
          scope: "scope",
          stamp: "stamp",
          unrestricted: true,
          expiresAt: Infinity,
          matchesBearer: () => true,
          locked: false,
        }),
      )
    }),
    (spy) => Effect.sync(() => spy.mockRestore()),
  )

const tools = (action: "ask" | "deny") => ({
  agent_permissions: { layers: [{ schema_version: 2, tools: { mcp: action } }] },
})

for (const mode of ["ask", "plan"] as const) {
  it.instance(
    `${mode} mode waits for an answer, and "always" covers the next connect`,
    Effect.gen(function* () {
      const permission = yield* Permission.Service
      const first = yield* connect(mode).pipe(Effect.forkScoped)
      yield* permission.reply({ requestID: (yield* pending).id, reply: "always" })
      expect(yield* Fiber.join(first)).toMatchObject({ source: "manual" })
      expect((yield* connect(mode)).source).not.toBe("manual")
      expect(yield* permission.list()).toEqual([])
    }),
    { config: { mcp } },
  )

  it.instance(
    `${mode} mode connects without a question under auto-approve`,
    Effect.gen(function* () {
      expect(yield* shield).toBe(true)
      expect((yield* connect(mode)).source).not.toBe("manual")
    }),
    { config: { mcp } },
  )

  it.instance(
    `${mode} mode keeps a configured deny under auto-approve`,
    Effect.gen(function* () {
      expect(yield* shield).toBe(true)
      const exit = yield* connect(mode).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      expect(String(exit)).toContain("PermissionDeniedError")
    }),
    { config: { mcp, permission: { mcp: "deny" } } },
  )

  it.instance(
    `${mode} mode cannot connect when the organization denies mcp`,
    Effect.gen(function* () {
      expect(yield* shield).toBe(true)
      yield* managed(tools("deny"))
      const exit = yield* connect(mode).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      expect(String(exit)).toContain("blocked by your organization's policy")
    }),
    { config: { mcp } },
  )

  for (const [label, policy, always] of [
    ["asks for mcp", tools("ask"), []],
    ["turns auto-approve off", { client_configuration: { disable_auto_approve: true } }, ["docs"]],
  ] as const) {
    it.instance(
      `${mode} mode still waits for an answer under auto-approve when the organization ${label}`,
      Effect.gen(function* () {
        const permission = yield* Permission.Service
        expect(yield* shield).toBe(true)
        yield* managed(policy)
        const asked = yield* connect(mode).pipe(Effect.forkScoped)
        const request = yield* pending
        expect(request).toMatchObject({ permission: "mcp", patterns: ["docs"], always, managed: { revision: 1 } })
        yield* permission.reply({ requestID: request.id, reply: "once", interactive: true })
        expect(yield* Fiber.join(asked)).toMatchObject({ source: "manual" })
      }),
      { config: { mcp } },
    )
  }
}
