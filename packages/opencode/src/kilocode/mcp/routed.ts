// fork_change - new file
import type { Tool, ToolExecutionOptions } from "ai"
import type { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Schema } from "effect"
import type { Config } from "@/config/config"
import { Permission } from "@/permission"
import * as McpOnDemand from "./on-demand"
import { toolName } from "./tool-id"

const Args = Schema.Record(Schema.String, Schema.Unknown)
const Call = Schema.Struct({
  name: Schema.String,
  tool: Schema.String,
  // Some models send a nested object as a JSON string.
  arguments: Schema.optional(Schema.Union([Args, Schema.fromJsonString(Args)])),
})

/** On-demand servers the agent reaches through `mcp`, so connecting one leaves its tool list and prompt alone. */
export function servers(cfg: Config.Info, ruleset: PermissionV1.Ruleset): ReadonlySet<string> {
  // An agent that may not use `mcp` has no other way to these tools and keeps seeing them directly.
  if (Permission.disabled(["mcp"], ruleset).has("mcp")) return new Set()
  return new Set(McpOnDemand.entries(cfg).map((entry) => entry.name))
}

async function call(tools: Record<string, Tool>, args: unknown, opts: ToolExecutionOptions) {
  const input = Schema.decodeUnknownSync(Call)(args)
  const execute = tools[toolName(input.name, input.tool)]?.execute
  if (!execute)
    throw new Error(
      `Tool "${input.tool}" is not available on MCP server "${input.name}". Use { "action": "connect", "name": "${input.name}" } to start the server and see its tools.`,
    )
  return { ...(await execute(input.arguments ?? {}, opts)), title: input.tool }
}

/** Lets `mcp` run the wrapped tools of on-demand servers, exactly as a direct MCP call would. */
export function attach(tools: Record<string, Tool>, deferred: Record<string, Tool>) {
  const base = tools.mcp
  const run = base?.execute
  if (!run) return tools
  tools.mcp = {
    ...base,
    execute: (args, opts) => (args.action === "call" ? call(deferred, args, opts) : run(args, opts)),
  }
  return tools
}
