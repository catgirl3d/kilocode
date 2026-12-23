// fork_change - new file
import type { Tool } from "ai"
import { Effect } from "effect"
import type { Agent } from "@/agent/agent"
import type { Config } from "@/config/config"
import { resolveKey } from "@/kilocode/agent"
import * as McpRouted from "@/kilocode/mcp/routed"
import { Permission } from "@/permission"
import type { MessageV2 } from "@/session/message-v2"
import type { Session } from "@/session/session"
import { KiloModePrefix } from "./mode-prefix"
import { KiloSessionPrompt } from "./prompt"

export namespace KiloModePrefixV1 {
  export interface Prefix {
    /** Its prompt, tool descriptions and catalogs open the request. The current agent still decides what may run. */
    agent: Agent.Info
    /** The request lists every tool that at least one of these rulesets allows. */
    rulesets: Permission.Ruleset[]
  }

  type Current = { agent: Agent.Info; session: Session.Info }

  export function rules(input: Current) {
    return Permission.merge(input.agent.permission, KiloSessionPrompt.guardPermissions(input))
  }

  export const resolve = Effect.fn("KiloModePrefixV1.resolve")(function* (
    input: Current & { agents: Pick<Agent.Interface, "get">; cfg: Config.Info; msgs: MessageV2.WithParts[] },
  ) {
    const own: Prefix = { agent: input.agent, rulesets: [rules(input)] }
    if (!input.agent.native) return own
    const modes = (yield* Effect.forEach(KiloModePrefix.MODES, (name) => input.agents.get(name))).filter(
      (mode) => mode?.native,
    )
    const code = modes.find((mode) => mode.name === "code")
    const used = input.msgs.flatMap((msg) => (msg.info.role === "user" ? [resolveKey(msg.info.agent)] : []))
    if (!code || !KiloModePrefix.shared({ current: input.agent, modes, used })) return own
    // A mode that may not use `mcp` needs the tools of on-demand servers in its own list, so it cannot share one.
    const routed = (agent: Agent.Info) => McpRouted.servers(input.cfg, rules({ agent, session: input.session })).size
    if (routed(code) !== routed(input.agent)) return own
    return { agent: code, rulesets: modes.map((agent) => rules({ agent, session: input.session })) }
  })

  /** Drops the tools that no mode of the prefix may use, and refuses the ones the current agent may not use. */
  export function gate(input: Current & { tools: Record<string, Tool>; prefix: Prefix }) {
    const names = Object.keys(input.tools)
    const hidden = input.prefix.rulesets.map((ruleset) => Permission.disabled(names, ruleset))
    const refused = Permission.disabled(names, rules(input))
    return Object.fromEntries(
      Object.entries(input.tools)
        .filter(([name]) => !hidden.every((set) => set.has(name)))
        .map(([name, tool]) => [name, refused.has(name) ? refuse(tool, name, input.agent.name) : tool]),
    )
  }

  function refuse(tool: Tool, name: string, mode: string): Tool {
    return {
      ...tool,
      execute: () => Promise.reject(new Error(`Tool '${name}' is not available in ${mode} mode.`)),
    }
  }
}
