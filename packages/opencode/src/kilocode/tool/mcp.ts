// fork_change - new file
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { MCP } from "@/mcp"
import { Permission } from "@/permission"
import { Session } from "@/session/session"
import * as McpOnDemand from "@/kilocode/mcp/on-demand"
import { KiloSessionPrompt } from "@/kilocode/session/prompt"
import { Tool } from "@/tool/tool"
import { KeyedMutex } from "@opencode-ai/core/effect/keyed-mutex"
import { Effect, Schema } from "effect"

const Params = Schema.Struct({
  action: Schema.Literals(["list", "connect", "call", "disconnect"]).annotate({
    description: "List servers, connect an on-demand server, call one of its tools, or disconnect it.",
  }),
  name: Schema.optional(
    Schema.String.annotate({ description: "The MCP server name for connect, call or disconnect." }),
  ),
  tool: Schema.optional(Schema.String.annotate({ description: "The tool to call, as named in the connect result." })),
  arguments: Schema.optional(
    Schema.Record(Schema.String, Schema.Unknown).annotate({
      description: "The input for the called tool, matching its schema.",
    }),
  ),
})

type Meta = {
  action: "list" | "connect" | "call" | "disconnect"
  ok: boolean
  server?: string
  status?: string
  truncated?: boolean
}

export const McpTool = Tool.define<
  typeof Params,
  Meta,
  MCP.Service | Config.Service | Agent.Service | Session.Service,
  "mcp"
>(
  "mcp",
  Effect.gen(function* () {
    const mcp = yield* MCP.Service
    const config = yield* Config.Service
    const agents = yield* Agent.Service
    const sessions = yield* Session.Service
    const locks = KeyedMutex.makeUnsafe<string>()

    const connected = Effect.fn("McpTool.connected")(function* (
      ctx: Tool.Context,
      name: string,
      state: "connected" | "already connected",
    ) {
      const agent = yield* agents.get(ctx.agent)
      const session = yield* sessions.get(ctx.sessionID).pipe(Effect.orDie)
      const ruleset = Permission.merge(agent.permission, KiloSessionPrompt.guardPermissions({ agent, session }))
      const tools = Object.values(Permission.visibleTools(yield* mcp.tools(), ruleset))
        .filter((item) => item.clientName === name)
        .map((item) => ({ name: item.def.name, description: item.def.description, inputSchema: item.def.inputSchema }))
      const instructions = (yield* mcp.instructions()).find((item) => item.name === name)?.instructions
      return {
        title: `MCP ${state}`,
        output: `MCP server "${name}" is ${state}.\n${McpOnDemand.manual(name, tools, instructions)}`,
        // The schemas must reach the agent whole, so the generic output limit is skipped.
        metadata: { action: "connect", ok: true, server: name, status: "connected", truncated: false } satisfies Meta,
      }
    })

    return {
      description:
        "Manage on-demand MCP servers and call their tools. Use list to report every known MCP server and its status. Use connect to start a server configured with on_demand: true: the result shows its instructions and the input schema of every tool you may call. Use call to run one of those tools, with the server in `name`, the tool in `tool` and its input in `arguments`. These tools never appear as separate tools. If their schemas are no longer visible in the conversation, use connect again to see them. Use disconnect to release a connected server. Unknown, incomplete, disabled, or non-on-demand servers return clear errors.",
      parameters: Params,
      execute: (params, ctx) =>
        Effect.gen(function* () {
          const cfg = yield* config.get()
          // Sessions run calls in kilocode/mcp/routed.ts, which reaches the wrapped tools directly.
          if (params.action === "call")
            return yield* Effect.die(new Error("MCP tools can only be called from a chat session."))
          if (params.action === "list") {
            const statuses = yield* mcp.status()
            const names = new Set([
              ...Object.keys(cfg.mcp ?? {}).filter((name) => McpOnDemand.isConfigured(cfg.mcp?.[name])),
              ...Object.keys(statuses),
            ])
            const items = Array.from(names)
              .map((name) => {
                const value = cfg.mcp?.[name]
                const entry = McpOnDemand.isConfigured(value) ? value : undefined
                return {
                  name,
                  status: statuses[name]?.status ?? "disabled",
                  ...(typeof entry?.description === "string" && entry.description.trim()
                    ? { description: entry.description }
                    : {}),
                  on_demand: entry?.on_demand === true,
                }
              })
              .sort((a, b) => a.name.localeCompare(b.name))
            return {
              title: "MCP servers",
              output: JSON.stringify(items, null, 2),
              metadata: { action: "list", ok: true } satisfies Meta,
            }
          }

          if (!params.name?.trim()) {
            return {
              title: params.action === "disconnect" ? "MCP disconnect failed" : "MCP connect failed",
              output: "A server name is required.",
              metadata: { action: params.action, ok: false } satisfies Meta,
            }
          }
          const name = params.name.trim()
          if (params.action === "disconnect") {
            return yield* locks.withLock(name)(
              Effect.gen(function* () {
                const result = McpOnDemand.disconnectable(cfg, name)
                if (!result.ok) {
                  return {
                    title: "MCP disconnect failed",
                    output: result.reason,
                    metadata: { action: "disconnect", ok: false, server: name } satisfies Meta,
                  }
                }
                const statuses = yield* mcp.status()
                if (statuses[name]?.status === "disabled") {
                  return {
                    title: "MCP already disconnected",
                    output: `MCP server "${name}" is not connected.`,
                    metadata: { action: "disconnect", ok: true, server: name } satisfies Meta,
                  }
                }
                yield* ctx.ask({
                  permission: "mcp",
                  patterns: [name],
                  always: [name],
                  metadata: { action: "disconnect", server: name },
                })
                const disconnected = yield* mcp.disconnect(name).pipe(
                  Effect.match({
                    onFailure: (error) => ({ ok: false as const, error: String(error) }),
                    onSuccess: () => ({ ok: true as const }),
                  }),
                )
                if (!disconnected.ok) {
                  return {
                    title: "MCP disconnect failed",
                    output: `MCP server "${name}" could not be disconnected: ${disconnected.error}`,
                    metadata: { action: "disconnect", ok: false, server: name } satisfies Meta,
                  }
                }
                const current = (yield* mcp.status())[name] ?? { status: "disabled" as const }
                if (current.status !== "disabled") {
                  const error = "error" in current ? ` Error: ${current.error}.` : ""
                  return {
                    title: "MCP disconnect failed",
                    output: `MCP server "${name}" could not be disconnected.${error}`,
                    metadata: { action: "disconnect", ok: false, server: name, status: current.status } satisfies Meta,
                  }
                }
                return {
                  title: "MCP disconnected",
                  output: `MCP server "${name}" is disconnected. Its tools are no longer available on later steps.`,
                  metadata: { action: "disconnect", ok: true, server: name, status: "disabled" } satisfies Meta,
                }
              }),
            )
          }
          return yield* locks.withLock(name)(
            Effect.gen(function* () {
              const result = McpOnDemand.connectable(cfg, name)
              if (!result.ok) {
                return {
                  title: "MCP connect failed",
                  output: result.reason,
                  metadata: { action: "connect", ok: false, server: name } satisfies Meta,
                }
              }

              const statuses = yield* mcp.status()
              if (statuses[name]?.status === "connected") {
                return yield* connected(ctx, name, "already connected")
              }

              yield* ctx.ask({
                permission: "mcp",
                patterns: [name],
                always: [name],
                metadata: { action: "connect", server: name },
              })
              yield* mcp
                .connect(name)
                .pipe(
                  Effect.catch((error) =>
                    Effect.logWarning("MCP connect failed", { server: name, error: String(error) }),
                  ),
                )
              const current = (yield* mcp.status())[name] ?? { status: "disabled" as const }
              if (current.status === "connected") {
                return yield* connected(ctx, name, "connected")
              }
              if (current.status === "needs_auth") {
                return {
                  title: "MCP connect failed",
                  output: `MCP server "${name}" needs OAuth authentication and cannot be connected yet. Run \`kilo mcp auth ${name}\` in the CLI or complete the MCP OAuth flow in the UI. Do not retry connect before authentication is completed.`,
                  metadata: { action: "connect", ok: false, server: name, status: current.status } satisfies Meta,
                }
              }
              const error = "error" in current ? ` Error: ${current.error}.` : ""
              const registration =
                current.status === "needs_client_registration"
                  ? " Fix client registration (clientId) in the server config before retrying."
                  : ""
              return {
                title: "MCP connect failed",
                output: `MCP server "${name}" connection status: ${current.status}.${error}${registration}`,
                metadata: { action: "connect", ok: false, server: name, status: current.status } satisfies Meta,
              }
            }),
          )
        }),
    }
  }),
)
