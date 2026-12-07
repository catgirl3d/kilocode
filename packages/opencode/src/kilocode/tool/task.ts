import { Effect, Exit, Schema } from "effect"
import type { BackgroundJob } from "@/background/job"
import { SessionID } from "@/session/schema" // fork_change
import path from "path"
import { Permission } from "@/permission"
import { sanitize } from "@/kilocode/mcp/tool-id"
import { PermissionAllowlist } from "../permission/allowlist"
import { guarded } from "../agent"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Global } from "@opencode-ai/core/global"
import * as Log from "@opencode-ai/core/util/log"
import { InstanceState } from "@/effect/instance-state" // fork_change
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import type { Session } from "../../session/session"
import type * as Tool from "../../tool/tool" // fork_change
import type { Agent } from "../../agent/agent"
import type { Config } from "../../config/config"
import { Provider } from "../../provider/provider"
import z from "zod"
import { permits, selectModel } from "./model-selection" // fork_change
import { KiloSubagentChoice } from "../session/subagent-choice" // fork_change - per-session subagent model

const log = Log.create({ service: "kilocode-task-model" })

// RATIONALE: Mirror narrow state slice Task tool consumes and ignore unrelated TUI fields.
const ModelState = z
  .object({
    model: z
      .record(
        z.string(),
        z.object({
          providerID: z.custom<ProviderV2.ID>(Schema.is(ProviderV2.ID)),
          modelID: z.custom<ModelV2.ID>(Schema.is(ModelV2.ID)),
        }),
      )
      .optional(),
    variant: z.record(z.string(), z.string().optional()).optional(),
  })
  .passthrough()

export namespace KiloTask {
  export const usageDescription =
    "Subagents launched with this tool are internal to the current session and create no worktrees or interactive sessions. To start visible Agent Manager sessions, use `agent_manager` only when the user explicitly asks."

  // fork_change start - model-facing task cancellation
  export const cancelOwned = Effect.fn("KiloTask.cancelOwned")(function* (input: {
    taskID?: string
    sessionID: SessionID
    sessions: Pick<Session.Interface, "get">
    jobs: Pick<BackgroundJob.Interface, "get">
    cancel: (sessionID: SessionID) => Effect.Effect<void>
    ask: Tool.Context["ask"]
    bypassAsk?: boolean
  }) {
    if (!input.taskID) return yield* Effect.fail(new Error("cancel=true requires task_id"))
    const child = yield* input.sessions
      .get(SessionID.make(input.taskID))
      .pipe(Effect.catchTag("NotFoundError", () => Effect.fail(new Error(`Unknown task_id: ${input.taskID}`))))
    if (child.parentID !== input.sessionID)
      return yield* Effect.fail(new Error(`Cannot cancel task ${input.taskID}: not a child of the current session`))
    if (!input.bypassAsk)
      yield* input.ask({
        permission: "task",
        patterns: [child.agent || "*"],
        always: ["*"],
        metadata: { description: "Cancel background task", subagent_type: child.agent },
      })
    yield* input.cancel(child.id)
    // Read back the job status: a job that settled completed/error before the
    // cancel took effect keeps that status, and its notify fiber still injects
    // the result — only "cancelled" guarantees no delivery.
    const status = (yield* input.jobs.get(child.id))?.status
    return { id: child.id, status }
  })

  // fork_change end

  export const ModelFields = {
    model: Schema.optional(Schema.NullOr(Schema.String)).annotate({
      description:
        "Optional subagent model name or qualified provider/model ID from agent_manager_models. Only set when the user explicitly requests a different model. Omit or send null to keep the normal subagent model.",
    }),
    provider: Schema.optional(Schema.NullOr(Schema.String)).annotate({
      description:
        "Optional provider ID from agent_manager_models. Only set when the user explicitly requests a provider. Requires model; omit or send null to prefer the current turn's provider, then Kilo Gateway.",
    }),
    variant: Schema.optional(Schema.NullOr(Schema.String)).annotate({
      description:
        "Optional reasoning effort override from agent_manager_models. Only set when the user explicitly requests a different reasoning effort. Omit or send null to keep the normal reasoning effort. Can be used without model.",
    }),
  }

  export const modelDescription =
    "Subagent model selection is enabled. Omit these fields, or send null, to keep the normal subagent model and reasoning defaults. Only override model, provider, or variant when the user explicitly requests it. Do not choose overrides on your own based on task complexity, cost, or latency. Use agent_manager_models only when an override is requested to find available models, providers, and variants; do not guess names or use model knowledge from training. This does not create Agent Manager sessions. Resumed tasks keep a model or variant explicitly chosen for them earlier; anything not chosen explicitly follows the current subagent settings. A variant-only override keeps the resolved model. A model override does not inherit the parent's reasoning effort; without variant it uses the subagent reasoning effort from settings when the model supports it, otherwise the model's default." // fork_change

  export const cancelForeground = Effect.fn("KiloTask.cancelForeground")(function* (
    jobs: Pick<BackgroundJob.Interface, "get">,
    id: SessionID,
    work: Effect.Effect<void>,
  ) {
    const job = yield* jobs.get(id)
    if (job?.metadata?.background === true || job?.status !== "running") return
    yield* work
  })

  export function start(
    jobs: Pick<BackgroundJob.Interface, "start" | "get" | "cancel">,
    cancel: (id: SessionID) => Effect.Effect<void>,
    notify?: (id: string) => Effect.Effect<void>,
  ) {
    return Effect.fn("KiloTask.start")(function* (input: BackgroundJob.StartInput & { id: SessionID }) {
      return yield* Effect.acquireRelease(
        jobs
          .start({ ...input, run: Effect.interruptible(input.run) })
          .pipe(Effect.tap((job) => (notify ? notify(job.id) : Effect.void))),
        (_, exit) =>
          Exit.hasInterrupts(exit)
            ? cancelForeground(jobs, input.id, Effect.all([cancel(input.id), jobs.cancel(input.id)], { discard: true }))
            : Effect.void,
      )
    })
  }

  /** Reject primary agents used as subagents */
  export function validate(info: Agent.Info, name: string) {
    if (info.mode === "primary") throw new Error(`Agent "${name}" is a primary agent and cannot be used as a subagent`)
  }

  /**
   * Build inherited permission ceilings from the calling agent.
   * Merges the static agent definition with the session's accumulated permissions
   * so denials survive multi-hop chains (plan → general → explore) without
   * overriding the selected subagent's own allowlist with parent ask/allow rules.
   *
   * OpenCode removed parent-agent inheritance entirely in anomalyco/opencode#31696.
   * Kilo intentionally differs: native-agent edit denials and parent notebook/MCP denials
   * remain hard ceilings for Plan Mode and MCP restrictions. A custom delegator's edit
   * policy governs only that agent: it is not projected onto the subagents it starts, so
   * even path-scoped denies such as `edit: { "secrets/**": "deny" }` stop there and no
   * longer confine delegated writes. Session edit denials still constrain every descendant,
   * so use a session-level edit restriction to confine a delegated workflow.
   * Parent ask/allow rules must not replace the selected subagent's policy.
   *
   * Edit is judged on the same `edit` ruleset as the rest of the loop: the session rules for a
   * custom delegator, everything for a native or unknown-provenance caller. A catch-all deny
   * followed by path allows is an allowlist baseline, not a blanket denial, so only its
   * specific denies are inherited there. Before this, such a caller lost edit/write in every
   * delegated subagent because the baseline was collapsed into a wildcard deny.
   *
   * Broad bash denies are deliberately NOT inherited from the calling agent. A read-only/delegating
   * agent (plan, ask, orchestrator) carries a `readOnlyBash` allowlist whose deny rules
   * (`*`, `git *`, shell-operator guards) exist only to shape that allowlist. Projecting
   * those denies onto a writable subagent capped commands the subagent's own config
   * explicitly allows (e.g. `git status`), surfacing phantom deny rules the user never
   * wrote (#11523). The subagent's own bash policy governs its bash capabilities; an
   * explicit session-scoped bash lockdown (sandbox / session deny) still reaches the
   * child via `deriveSubagentSessionPermission`, which inherits session deny rules. Built-in
   * Explore has its own enforcement-level read-only bash policy, so every caller retains that
   * boundary without projecting a delegator's bash rules onto custom writable subagents.
   *
   * The caller must resolve `caller` (Agent.Info) and `session` (Session.Info)
   * before calling. This function is pure/synchronous.
   */
  export function inherited(input: {
    caller: Agent.Info
    session: Pick<Session.Info, "permission">
    mcp: Config.Info["mcp"]
  }): Permission.Ruleset {
    const session = input.session.permission ?? []
    const rules = Permission.merge(input.caller.permission ?? [], session)
    const edit = input.caller.native === false ? session : rules
    const prefixes = Object.keys(input.mcp ?? {}).map((k) => sanitize(k) + "_")
    const isMcp = (p: string) => prefixes.some((prefix) => p.startsWith(prefix))
    const mutation = mutations()
    // `guarded` covers the tools a read-only mode may never regain from config; keeping
    // it here too stops a Plan-launched subagent from reaching them under a catch-all.
    // `bash` is intentionally excluded — see the doc comment above (#11523).
    // Only `*`-permission rules can match the literal input "*", so this is true exactly
    // for the modes whose guard sets `"*": "deny"` and for a global deny-all config.
    const readonly = Permission.evaluate("*", "*", rules).action === "deny"
    const inherited = [
      ...rules.filter((rule) => rule.permission !== "edit"),
      ...edit.filter((rule) => rule.permission === "edit" && rule.action === "deny"),
    ].filter(
      (r: Permission.Rule) =>
        r.action === "deny" &&
        (isMcp(r.permission) ||
          (r.permission === "edit"
            ? readonly || r.pattern !== "*" || !PermissionAllowlist.exceptions("edit", edit)
            : mutation.has(r.permission))),
    )
    for (const permission of mutation) {
      if (Permission.evaluate(permission, "*", permission === "edit" ? edit : rules).action !== "deny") continue
      if (!readonly && PermissionAllowlist.exceptions(permission, permission === "edit" ? edit : rules)) continue
      inherited.push({ permission, pattern: "*", action: "deny" })
    }
    const scoped = rules.filter((rule) => rule.permission !== "*")
    for (const permission of ["board_read", "board_post"]) {
      if (Permission.evaluate(permission, "*", scoped).action !== "deny") continue
      if (Permission.evaluate(permission, "*", rules).action !== "deny") continue
      inherited.push({ permission, pattern: "*", action: "deny" })
    }
    return merge(inherited)
  }

  /**
   * Merge a resumed child session's stored permission with a freshly built ceiling.
   * Children created before the allowlist fix carry a flattened catch-all deny for a
   * mutation the caller only scoped, and appending the fresh rules after it left the
   * stale deny winning. Drop only catch-all mutation denies the fresh ceiling does not
   * reproduce; specific denies and intentional read-only ceilings survive.
   */
  export function refresh(stale: Permission.Ruleset, fresh: Permission.Ruleset) {
    const mutation = mutations()
    const keep = (rule: Permission.Rule) =>
      !(
        rule.action === "deny" &&
        rule.pattern === "*" &&
        mutation.has(rule.permission) &&
        !fresh.some((next) => next.action === "deny" && next.pattern === "*" && next.permission === rule.permission)
      )
    return merge(stale.filter(keep), fresh)
  }

  /** Tools whose permission is mutated by the calling agent's ceilings. */
  function mutations() {
    return new Set(["edit", ...guarded.filter((p) => p !== "bash")])
  }

  // fork_change start
  /**
   * Extra permission rules appended to subagent sessions.
   *
   * Both orchestration tools stay closed by default: `task` follows upstream's
   * `subagent_depth` opt-in, and `agent_manager` opens only when the subagent's own
   * config explicitly allows it (`allowsOrchestration`). A global catch-all or a
   * persisted "always allow" approval merges into every agent and must not lift the
   * Agent Manager boundary. Session rules are evaluated after the agent's, so these
   * denies also hide the tools from the subagent.
   */
  export function permissions(rules: Permission.Ruleset, task = false, orchestrate = false): Permission.Ruleset {
    // fork_change end

    return [
      ...(task ? [] : [{ permission: "task", pattern: "*", action: "deny" as const }]),
      ...(orchestrate ? [] : [{ permission: "agent_manager", pattern: "*", action: "deny" as const }]), // fork_change
      { permission: "question", pattern: "*", action: "deny" },
      { permission: "suggest", pattern: "*", action: "deny" },
      ...rules,
    ]
  }

  // fork_change start
  /**
   * True when the agent's own configuration explicitly allows the Agent Manager tool.
   * Reads the raw per-agent block, not the resolved agent Info: global permission rules
   * and persisted approvals merge into every agent and would otherwise reopen the boundary.
   */
  export function allowsOrchestration(input: { config: Pick<Config.Info, "agent">; name: string }): boolean {
    const entry = input.config.agent?.[input.name]?.permission?.agent_manager
    if (entry == null) return false
    if (typeof entry === "string") return entry === "allow"
    return Object.values(entry).some((action) => action === "allow")
  }
  // fork_change end

  export function merge(...rulesets: Permission.Ruleset[]): Permission.Rule[] {
    const result: Permission.Rule[] = []
    const seen = new Set<string>()
    for (const rule of rulesets.flat()) {
      const key = `${rule.permission}\u0000${rule.pattern}\u0000${rule.action}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push(rule)
    }
    return result
  }

  type Model = { providerID: ProviderV2.ID; modelID: ModelV2.ID }
  type Saved = Model & { variant?: string }
  type Choice = { model: Model; variant?: string; sticky?: boolean; direct?: boolean }
  type Workflow = { model: Model; variant?: string }

  function key(model: Model) {
    return `${model.providerID}/${model.modelID}`
  }

  function parse(value: string | null | undefined): Model | undefined {
    if (!value) return undefined
    const [providerID, ...parts] = value.split("/")
    const modelID = parts.join("/")
    if (!providerID || !modelID) return undefined
    return {
      providerID: ProviderV2.ID.make(providerID),
      modelID: ModelV2.ID.make(modelID),
    }
  }

  /**
   * Resolve a configured model reference. A value is matched against the
   * provider catalog by qualified `provider/model` key, model ID, then display
   * name, preferring the parent session's provider so a custom provider's
   * display name (e.g. "codestral (latest)") resolves to that provider's model
   * instead of failing with an empty model ID. A model ID or display name may
   * itself contain `/`, so the catalog is consulted before a slash is treated
   * as a provider separator. Unresolvable or ambiguous names log a warning and
   * resolve to undefined, so the caller falls back to the next model source.
   */
  const resolve = Effect.fn("KiloTask.resolve")(function* (input: {
    value: string
    preferred: string
    provider: Provider.Interface
  }) {
    const value = input.value.trim()
    if (!value) return undefined
    const providers = yield* input.provider.list()
    const all = Object.values(providers).flatMap((provider) =>
      Object.values(provider.models).map((model) => ({ providerID: provider.id, model })),
    )
    const query = value.toLowerCase()
    const keys = all.filter((item) => `${item.providerID}/${item.model.id}`.toLowerCase() === query)
    const ids = all.filter((item) => item.model.id.toLowerCase() === query)
    const named = all.filter((item) => item.model.name.toLowerCase() === query)
    const matched = keys.length ? keys : ids.length ? ids : named
    if (matched.length === 0) {
      if (value.includes("/")) return parse(value)
      log.warn("task model name is not available", { value })
      return undefined
    }
    const preferred = matched.filter((item) => item.providerID === input.preferred)
    const pool = preferred.length ? preferred : matched
    if (pool.length > 1) {
      log.warn("task model name is ambiguous", {
        value,
        providers: pool.map((item) => item.providerID),
      })
      return undefined
    }
    return {
      providerID: ProviderV2.ID.make(pool[0].providerID),
      modelID: ModelV2.ID.make(pool[0].model.id),
    }
  })

  const saved = Effect.fn("KiloTask.savedModel")(function* (name: string) {
    if (Flag.KILO_CLIENT !== "cli") return undefined
    const file = path.join(Global.Path.state, "model.json")
    const state = yield* Effect.tryPromise({
      try: () =>
        Bun.file(file)
          .text()
          .then((raw) => ModelState.safeParse(JSON.parse(raw)))
          .then((result) => (result.success ? result.data : undefined))
          .catch(() => undefined),
      catch: () => undefined,
    })
    const model = state?.model?.[name]
    if (!model) return undefined
    return {
      ...model,
      variant: state?.variant?.[`${model.providerID}/${model.modelID}`],
    }
  })

  const defaults = Effect.fn("KiloTask.defaultModel")(function* (input: {
    name: string
    agent: Pick<Agent.Info, "model" | "variant">
    config: Pick<Config.Info, "subagent_model" | "subagent_variant" | "subagent_variant_overrides">
    parent: Model
    variant?: string
    workflow?: Workflow
    session?: Model // fork_change - subagent model chosen in the chat for this session
    provider: Provider.Interface
  }) {
    const state = yield* saved(input.name)
    const configured = input.config.subagent_model
      ? yield* resolve({
          value: input.config.subagent_model,
          preferred: input.parent.providerID,
          provider: input.provider,
        })
      : undefined
    // A bare model name in the agent config is parsed by Provider.parseModel
    // into an empty modelID (providerID holds the name); resolve it to a real
    // provider/model pair instead of launching a child with an empty ID.
    const agentModel = input.agent.model
      ? input.agent.model.modelID
        ? input.agent.model
        : yield* resolve({
            value: input.agent.model.providerID,
            preferred: input.parent.providerID,
            provider: input.provider,
          })
      : undefined
    const override = (model: Model) => input.config.subagent_variant_overrides?.[key(model)] ?? undefined
    const choices: Array<Choice | undefined> = [
      input.workflow ? { ...input.workflow, direct: true } : undefined,
      state
        ? {
            model: { providerID: state.providerID, modelID: state.modelID },
            variant: state.variant,
            sticky: true,
          }
        : undefined,
      agentModel ? { model: agentModel, variant: input.agent.variant, direct: true } : undefined,
      input.session ? { model: input.session, variant: input.config.subagent_variant ?? undefined } : undefined, // fork_change - above the Settings default, below the agent's own model
      configured ? { model: configured, variant: input.config.subagent_variant ?? undefined } : undefined,
    ]

    for (const choice of choices) {
      if (!choice) continue
      if (choice.direct) {
        const value = override(choice.model)
        if (!value) return { model: choice.model, variant: choice.variant }
        const full = yield* input.provider.getModel(choice.model.providerID, choice.model.modelID)
        const variant = full.variants?.[value] ? value : choice.variant
        return { model: choice.model, variant }
      }
      const full = yield* input.provider.getModel(choice.model.providerID, choice.model.modelID).pipe(
        Effect.catchTag("ProviderModelNotFoundError", (err) =>
          Effect.sync(() => {
            log.debug("skipping unavailable task subagent model", {
              providerID: choice.model.providerID,
              modelID: choice.model.modelID,
              err,
            })
            return undefined
          }),
        ),
      )
      if (!full) continue
      const fallback = choice.variant && full.variants?.[choice.variant] ? choice.variant : undefined
      const value = override(choice.model)
      const variant = value && full.variants?.[value] ? value : fallback
      return {
        model: choice.sticky && variant ? { ...choice.model, variant } : choice.model,
        variant,
      }
    }

    const value = override(input.parent)
    if (!value) return { model: input.parent, variant: input.variant }
    const full = yield* input.provider
      .getModel(input.parent.providerID, input.parent.modelID)
      .pipe(Effect.catchTag("ProviderModelNotFoundError", () => Effect.succeed(undefined)))
    const variant = full?.variants?.[value] ? value : input.variant
    return { model: input.parent, variant }
  })

  // fork_change start - resumed tasks follow settings except for explicit task choices
  type Pin = { model?: Model; variant?: string }

  const PIN = "kilo.task.pin"

  const PinState = z.object({
    model: z
      .object({
        providerID: z.custom<ProviderV2.ID>(Schema.is(ProviderV2.ID)),
        modelID: z.custom<ModelV2.ID>(Schema.is(ModelV2.ID)),
      })
      .optional(),
    variant: z.string().optional(),
  })

  /** Model and variant that task calls chose explicitly for a child session. */
  export function pinned(metadata: Session.Info["metadata"]): Pin | undefined {
    const result = PinState.safeParse(metadata?.[PIN])
    return result.success ? result.data : undefined
  }

  /** Child session metadata that stores the pin, or undefined when nothing changes. */
  export function remember(metadata: Session.Info["metadata"], pin: Pin) {
    if (!pin.model && !pin.variant) return undefined
    const prev = pinned(metadata)
    if (
      prev?.model?.providerID === pin.model?.providerID &&
      prev?.model?.modelID === pin.model?.modelID &&
      prev?.variant === pin.variant
    )
      return undefined
    return {
      ...metadata,
      [PIN]: {
        ...(pin.model ? { model: { providerID: pin.model.providerID, modelID: pin.model.modelID } } : {}),
        ...(pin.variant ? { variant: pin.variant } : {}),
      },
    }
  }

  /** Subagent reasoning effort from settings for a model chosen without one, when the model supports it. */
  function preset(
    config: Pick<Config.Info, "subagent_variant" | "subagent_variant_overrides">,
    model: Model,
    variants: Record<string, unknown> | undefined,
  ) {
    const supported = (value: string | null | undefined) =>
      value && variants && Object.hasOwn(variants, value) ? value : undefined
    return supported(config.subagent_variant_overrides?.[key(model)]) ?? supported(config.subagent_variant)
  }

  const base = Effect.fn("KiloTask.baseModel")(function* (input: Parameters<typeof defaults>[0], pin: Pin) {
    if (pin.model) {
      if (pin.variant) return { model: pin.model, variant: pin.variant }
      const info = yield* input.provider
        .getModel(pin.model.providerID, pin.model.modelID)
        .pipe(Effect.catchTag("ProviderModelNotFoundError", () => Effect.succeed(undefined)))
      return { model: pin.model, variant: preset(input.config, pin.model, info?.variants) }
    }
    const resolved = yield* defaults(input)
    if (!pin.variant) return resolved
    const full = yield* input.provider
      .getModel(resolved.model.providerID, resolved.model.modelID)
      .pipe(Effect.catchTag("ProviderModelNotFoundError", () => Effect.succeed(undefined)))
    return full?.variants?.[pin.variant] ? { model: resolved.model, variant: pin.variant } : resolved
  })
  // fork_change end

  // fork_change start - [fork] explicit task model choices stay inside experimental.task_models
  function allows(list: string[], model: Model) {
    return permits(list, `${model.providerID}/${model.modelID}`)
  }

  /** Tool description lines for experimental.task_models; empty when every model is allowed. */
  export function allowance(cfg: Pick<Config.Info, "experimental">) {
    const list = cfg.experimental?.task_models ?? []
    if (cfg.experimental?.task_model_selection !== true || list.length === 0) return []
    return [
      `Model overrides are limited to these provider/model IDs from Kilo settings: ${list.join(", ")}. Pass one of them as model instead of searching agent_manager_models; any other model is rejected. Resuming a task whose earlier model choice is no longer listed fails until you pass an allowed model.`,
    ]
  }
  // fork_change end

  export const resolveModel = Effect.fn("KiloTask.resolveModel")(function* (
    input: Parameters<typeof defaults>[0] & {
      enabled?: boolean // fork_change
      allowed?: string[] // fork_change - [fork] experimental.task_models
      selection?: { model?: string | null; provider?: string | null; variant?: string | null }
      pin?: Pin // fork_change - explicit choices stored on a resumed child
    },
  ) {
    const selection = input.selection ?? {}
    const requested = Object.values(selection).some((value) => value != null)
    // fork_change start - reject explicit task model overrides unless enabled
    if (requested && !input.enabled) {
      return yield* Effect.fail(
        new Error("Task model selection requires experimental.task_model_selection=true in Kilo config"),
      )
    }
    // fork_change end
    if (requested && Object.values(selection).some((value) => value != null && !value.trim())) {
      return yield* Effect.fail(new Error("Task model, provider, and variant must not be empty when specified"))
    }
    if (selection.provider && !selection.model) {
      return yield* Effect.fail(new Error("Task provider requires a model"))
    }
    // fork_change start - a resumed task follows settings except for its explicit choices
    // Pins come from the opt-in experiment; with it off, a resume follows settings only.
    const pin: Pin = input.enabled ? (input.pin ?? {}) : {}
    const list = input.allowed ?? []
    if (!selection.model && pin.model && !allows(list, pin.model)) {
      return yield* Effect.fail(
        new Error(
          `Task model ${pin.model.providerID}/${pin.model.modelID} chosen for this task earlier is not in experimental.task_models. Pass an allowed model to resume it. Allowed models: ${list.join(", ")}.`,
        ),
      )
    }
    const source = selection.model ? undefined : yield* base(input, pin)
    if (!requested && source) return { ...source, pin }
    // fork_change end
    const providers = yield* input.provider.list()
    const selected = selectModel(selection, providers, source, input.parent.providerID, list) // fork_change
    if ("error" in selected) return yield* Effect.fail(new Error(`Task ${selected.error}`))
    // fork_change start - remember what this call chose explicitly
    const variant =
      selected.variant ??
      (selection.model
        ? preset(
            input.config,
            selected.model,
            providers[selected.model.providerID]?.models[selected.model.modelID]?.variants,
          )
        : undefined)
    return {
      ...selected,
      variant,
      pin: {
        model: selection.model ? selected.model : pin.model,
        variant: selection.variant ? selected.variant : selection.model ? undefined : pin.variant,
      },
    }
    // fork_change end
  })

  // fork_change start - per-session subagent model
  type Node = { parentID?: string; metadata?: Record<string, unknown> }
  const HOPS = 16

  /**
   * Subagent model the chat chose for this session. Starts at the calling
   * session and walks up its parents until one stores a valid choice. Child
   * sessions never store their own, so a nested task follows the root chat.
   * A missing ancestor ends the walk without a choice.
   */
  export const sessionChoice = Effect.fn("KiloTask.sessionChoice")(function* (input: {
    start: Node
    get: (id: string) => Effect.Effect<Node | undefined>
  }) {
    const walk = (node: Node, hops: number): Effect.Effect<Model | undefined> =>
      Effect.gen(function* () {
        const choice = KiloSubagentChoice.read(node.metadata)
        if (choice)
          return { providerID: ProviderV2.ID.make(choice.providerID), modelID: ModelV2.ID.make(choice.modelID) }
        if (!node.parentID || hops >= HOPS) return undefined
        const next = yield* input.get(node.parentID)
        if (!next) return undefined
        return yield* walk(next, hops + 1)
      })
    return yield* walk(input.start, 0)
  })
  // fork_change end

  export function workflow(value: unknown): Workflow | undefined {
    if (!value || typeof value !== "object") return undefined
    const item = (value as { workflow?: unknown }).workflow
    if (!item || typeof item !== "object") return undefined
    const model = (item as { model?: unknown }).model
    if (!model || typeof model !== "object") return undefined
    const providerID = (model as { providerID?: unknown }).providerID
    const modelID = (model as { modelID?: unknown }).modelID
    if (typeof providerID !== "string" || typeof modelID !== "string") return undefined
    const variant = (item as { variant?: unknown }).variant
    return {
      model: { providerID: ProviderV2.ID.make(providerID), modelID: ModelV2.ID.make(modelID) },
      variant: typeof variant === "string" ? variant : undefined,
    }
  }

  // fork_change start - [fork] claim each background settlement once per instance
  export const makeSettlementState = InstanceState.make(() => Effect.succeed(new Set<string>()))

  export type SettlementClaim = "delivery" | "event"

  const SETTLEMENT_LIMIT = 2_048

  export const claimSettlement = (
    delivered: InstanceState.InstanceState<Set<string>>,
    jobID: string,
    startedAt: number,
    kind: SettlementClaim = "delivery",
  ) =>
    InstanceState.useEffect(delivered, (set) =>
      Effect.sync(() => {
        // A resumed task reuses the child session id, so the run start time keeps
        // each settlement claimable once while still deduplicating its waiters.
        // Delivery and the side-channel event are independent claims: the foreground
        // waiter may publish the event without consuming the injector's delivery slot.
        const key = `${kind}:${jobID}:${startedAt}`
        if (set.has(key)) return false
        set.add(key)
        while (set.size > SETTLEMENT_LIMIT) {
          const oldest = set.values().next().value
          if (oldest === undefined) break
          set.delete(oldest)
        }
        return true
      }),
    )
  // fork_change end
}
