import * as Tool from "./tool"
import DESCRIPTION from "./task.txt"
import { ToolJsonSchema } from "./json-schema"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { BackgroundJob } from "@/background/job"
import { Session } from "@/session/session"
import { SessionID, MessageID } from "../session/schema"
import { MessageV2 } from "../session/message-v2"
import { Agent } from "../agent/agent"
import { deriveSubagentSessionPermission } from "../agent/subagent-permissions"
import type { SessionPrompt } from "../session/prompt"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider" // kilocode_change
import { SessionDrain } from "@/kilocode/session/drain" // kilocode_change
import { EventV2Bridge } from "@/event-v2-bridge" // kilocode_change
import { KiloTask } from "../kilocode/tool/task" // kilocode_change
import * as KiloTaskSettlement from "../kilocode/tool/task-settlement" // kilocode_change - [fork] publish Task job settlement once
import { KiloTaskBackgroundProcess } from "../kilocode/tool/task-background-process" // kilocode_change
import { KiloCostPropagation } from "../kilocode/session/cost-propagation" // kilocode_change
import { KiloSessionProcessor } from "../kilocode/session/processor" // kilocode_change
import { KiloSession } from "../kilocode/session" // kilocode_change
import { resumeHint } from "../kilocode/task-resume" // kilocode_change
import { errorMessage } from "@/util/error" // kilocode_change
import { Effect, Exit, Schema, Scope } from "effect"
import { Cause } from "effect" // kilocode_change
import { EffectBridge } from "@/effect/bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import * as SandboxPolicy from "@/kilocode/sandbox/policy" // kilocode_change
import { Database } from "@opencode-ai/core/database/database"
import { KiloSnapshotGate } from "@/kilocode/snapshot/gate" // kilocode_change - [fork]

export interface TaskPromptOps {
  cancel(sessionID: SessionID): Effect.Effect<void>
  resolvePromptParts(template: string): Effect.Effect<SessionPrompt.PromptInput["parts"]>
  prompt(input: SessionPrompt.PromptInput): Effect.Effect<SessionV1.WithParts>
  snapshot?: KiloSnapshotGate.Owner // kilocode_change - [fork] keep background settlement on its root prompt
}

const id = "task"
const BACKGROUND_DESCRIPTION = [
  "Background mode: background=true launches the subagent asynchronously and returns immediately.",
  "Use foreground if you need the result before proceeding. Otherwise use background for non-overlapping work, or end this turn with a brief interim status. Ending the turn does not mean the task is done: its completion notification will resume you with the result, so report completion only after that notification arrives.", // kilocode_change - [fork] distinguish turn end from task completion
  "You will be notified automatically when it finishes.",
].join(" ")
const BACKGROUND_STARTED = [
  "The task is working in the background. You will be notified automatically when it finishes.",
  "DO NOT sleep, poll for progress, ask the task for status, or duplicate this task's work — avoid working with the same files or topics it is using.",
  "Work on non-overlapping tasks, or briefly tell the user what you launched and end your response.",
].join("\n")
const BACKGROUND_UPDATED = [
  "Additional context sent to the running background task.",
  "The task is still working in the background. You will be notified automatically when it finishes.",
  "DO NOT sleep, poll for progress, ask the task for status, or duplicate this task's work — avoid working with the same files or topics it is using.",
  "Work on non-overlapping tasks, or briefly tell the user what you sent and end your response.",
].join("\n")

const BaseParameterFields = {
  // kilocode_change start - launch fields optional for cancel mode; guarded at runtime
  description: Schema.optional(Schema.String).annotate({ description: "A short (3-5 words) description of the task" }),
  prompt: Schema.optional(Schema.String).annotate({ description: "The task for the agent to perform" }),
  subagent_type: Schema.optional(Schema.String).annotate({
    description: "The type of specialized agent to use for this task",
  }),
  // kilocode_change end
  task_id: Schema.optional(Schema.String).annotate({
    description:
      "Task session ID to resume a task, or to cancel a background task you launched in this session when cancel=true.", // kilocode_change
  }),
  command: Schema.optional(Schema.String).annotate({ description: "The command that triggered this task" }),
  // kilocode_change start
  cancel: Schema.optional(Schema.Boolean).annotate({
    description:
      "Set true with task_id to stop a running background task you launched in this session. Only task_id is required; description/prompt/subagent_type are only required when launching a task.",
  }),
  // kilocode_change end
}

const BaseParameters = Schema.Struct(BaseParameterFields)

export const Parameters = Schema.Struct({
  ...BaseParameterFields,
  ...KiloTask.ModelFields, // kilocode_change
  background: Schema.optional(Schema.Boolean).annotate({
    description:
      "Run the agent in the background. You will be notified when it completes. DO NOT sleep, poll, or proactively check on its progress",
  }),
})

function renderOutput(input: {
  sessionID: SessionID
  state: "running" | "completed" | "error"
  summary?: string
  text: string
}) {
  const tag = input.state === "error" ? "task_error" : "task_result"
  // kilocode_change start - surface the resumable task_id when a background subagent fails (#11620)
  const hint = resumeHint(input.sessionID)
  const body = input.state === "error" && !input.text.includes(hint) ? `${input.text}\n${hint}` : input.text
  // kilocode_change end
  return [
    `<task id="${input.sessionID}" state="${input.state}">`,
    ...(input.summary ? [`<summary>${input.summary}</summary>`] : []),
    `<${tag}>`,
    body, // kilocode_change - was input.text
    `</${tag}>`,
    "</task>",
  ].join("\n")
}

export const TaskTool = Tool.define(
  id,
  Effect.gen(function* () {
    const agent = yield* Agent.Service
    const background = yield* BackgroundJob.Service
    const config = yield* Config.Service
    const sessions = yield* Session.Service
    const provider = yield* Provider.Service // kilocode_change
    const drain = yield* SessionDrain.Service // kilocode_change
    const events = yield* EventV2Bridge.Service // kilocode_change
    const scope = yield* Scope.Scope
    const delivered = yield* KiloTask.makeSettlementState // kilocode_change - [fork] initialize settlement claims per tool service
    const flags = yield* RuntimeFlags.Service
    const database = yield* Database.Service

    const run = Effect.fn("TaskTool.execute")(function* (
      params: Schema.Schema.Type<typeof Parameters>,
      ctx: Tool.Context,
    ) {
      // kilocode_change start
      const ops = ctx.extra?.promptOps as TaskPromptOps | undefined
      if (!ops) return yield* Effect.fail(new Error("TaskTool requires promptOps in ctx.extra"))
      if (params.cancel === true) {
        const named = ctx.extra?.namedAgentTypes
        const outcome = yield* KiloTask.cancelOwned({
          taskID: params.task_id,
          sessionID: ctx.sessionID,
          sessions,
          jobs: background,
          cancel: ops.cancel,
          ask: ctx.ask,
          bypassAsk: Array.isArray(named) && named.length > 0,
        })
        // Report the post-cancel job status truthfully:
        // only "cancelled" guarantees the notify fiber skips result injection.
        if (outcome.status === "cancelled")
          return {
            title: "Cancel task",
            metadata: { task: outcome.id, status: outcome.status },
            output: `Task cancelled: ${outcome.id}. Its background result will not be delivered.`,
          }
        if (outcome.status === "completed" || outcome.status === "error")
          return {
            title: "Cancel task",
            metadata: { task: outcome.id, status: outcome.status },
            output: `Task ${outcome.id} had already finished (status: ${outcome.status}) before the cancel took effect. Its result was or will be delivered as usual.`,
          }
        return {
          title: "Cancel task",
          metadata: { task: outcome.id, status: outcome.status ?? "unknown" },
          output: `Cancel requested for task ${outcome.id} (job status: ${outcome.status ?? "unknown"}). The child session was stopped; if the job already finished, its result was or will be delivered as usual.`,
        }
      }
      if (!params.description || !params.prompt || !params.subagent_type)
        return yield* Effect.fail(
          new Error(
            "task requires description, prompt, and subagent_type when launching (cancel is not true). Rewrite the input.",
          ),
        )
      const description = params.description
      const prompt = params.prompt
      const subagentType = params.subagent_type
      // kilocode_change end
      const cfg = yield* config.get()
      const selection = cfg.experimental?.task_model_selection === true // kilocode_change - [fork] restore opt-in selection
      const runInBackground = params.background === true
      if (runInBackground && !flags.experimentalBackgroundSubagents) {
        return yield* Effect.fail(new Error("Background subagents require KILO_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true"))
      }

      const parent = yield* sessions.get(ctx.sessionID)
      let current = parent
      let depth = 0
      while (current.parentID) {
        // kilocode_change start - tolerate pruned or corrupt ancestor rows
        const next = yield* sessions
          .get(current.parentID)
          .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(undefined)))
        if (!next) break
        // kilocode_change end
        depth++
        current = next // kilocode_change
      }
      if (depth >= (cfg.subagent_depth ?? 1)) {
        return yield* Effect.fail(
          new Error(
            `Subagent depth limit reached (${cfg.subagent_depth ?? 1}). Increase "subagent_depth" to allow nested subagents.`,
          ),
        )
      }

      // kilocode_change start - an explicit agent selection bypasses local confirmation, not managed policy
      const request = {
        permission: id,
        patterns: [subagentType], // [fork]
        always: ["*"],
        metadata: { description, subagent_type: subagentType }, // [fork]
      }
      const named = ctx.extra?.namedAgentTypes
      const explicit = Array.isArray(named) && named.includes(subagentType) // [fork]
      if (!explicit) yield* ctx.ask(request)
      if (explicit && ctx.checkManaged) yield* ctx.checkManaged(request)
      // kilocode_change end

      const next = yield* agent.get(subagentType) // kilocode_change
      if (!next) {
        return yield* Effect.fail(new Error(`Unknown agent type: ${subagentType} is not a valid agent type`)) // kilocode_change
      }
      // kilocode_change start — reject primary agents; only subagent/all modes allowed
      KiloTask.validate(next, subagentType)
      // kilocode_change end

      // kilocode_change start - nested task follows subagent_depth; Agent Manager needs the subagent's own opt-in
      const canTask = depth + 1 < (cfg.subagent_depth ?? 1)
      const canOrchestrate = KiloTask.allowsOrchestration({ config: cfg, name: next.name })
      // kilocode_change end
      const canTodo = next.permission.some((rule) => rule.permission === "todowrite")

      const session = params.task_id
        ? yield* sessions.get(SessionID.make(params.task_id)).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        : undefined
      if (session && session.parentID !== ctx.sessionID) {
        return yield* Effect.fail(
          new Error(`Cannot resume session ${params.task_id}: not a child of the current session`),
        ) // kilocode_change - prevent cross-session task resume
      }
      // kilocode_change start
      const msg = yield* MessageV2.get({ sessionID: ctx.sessionID, messageID: ctx.messageID }).pipe(
        Effect.provideService(Database.Service, database),
        Effect.orDie,
      )
      if (msg.info.role !== "assistant") return yield* Effect.fail(new Error("Not an assistant message"))
      const source = { modelID: msg.info.modelID, providerID: msg.info.providerID }
      // [fork] per-session subagent model: the chat's own choice, found from this session or its ancestors
      const choice = yield* KiloTask.sessionChoice({
        start: parent,
        get: (id) =>
          sessions.get(SessionID.make(id)).pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(undefined))), // [fork]
      })
      const selected = yield* KiloTask.resolveModel({
        name: next.name,
        agent: next,
        config: cfg,
        parent: source,
        variant: msg.info.variant,
        workflow: KiloTask.workflow(ctx.extra),
        session: choice, // [fork] per-session subagent model
        provider,
        enabled: selection, // [fork] restore opt-in selection gate
        allowed: cfg.experimental?.task_models, // [fork] limit explicit model choices
        selection: { model: params.model, provider: params.provider, variant: params.variant },
        pin: KiloTask.pinned(session?.metadata), // [fork] resumed tasks follow settings except explicit choices
      })
      const model = selected.model
      const variant = selected.variant
      const reasoning = msg.info.variant
      // kilocode_change end
      // kilocode_change start — inherit edit/bash/MCP restrictions from calling agent
      const caller = yield* agent.get(ctx.agent)
      const rules = KiloTask.inherited({ caller, session: parent, mcp: cfg.mcp })
      const childPermission = KiloTask.merge(
        deriveSubagentSessionPermission({
          parentSessionPermission: parent.permission ?? [],
          subagent: next,
        }),
        cfg.experimental?.primary_tools?.map((permission) => ({
          permission,
          pattern: "*",
          action: "deny" as const,
        })) ?? [],
        KiloTask.permissions(rules, canTask, canOrchestrate),
      )
      // kilocode_change end
      // kilocode_change start - refresh current parent restrictions when resuming an existing task session
      if (ctx.recheck) yield* ctx.recheck()
      const fallback = SandboxPolicy.fallback(cfg)
      if (session) {
        yield* SandboxPolicy.inherit(ctx.sessionID, session.id, fallback)
        const permission = KiloTask.refresh(session.permission ?? [], childPermission)
        session.permission = permission
        yield* sessions.setPermission({ sessionID: session.id, permission })
        const fresh = yield* sessions.get(session.id) // [fork] current metadata so the pin write keeps concurrent changes
        const metadata = KiloTask.remember(fresh.metadata, selected.pin) // [fork] keep explicit task model choices
        if (metadata) yield* sessions.setMetadata({ sessionID: session.id, metadata }) // [fork]
      }
      // kilocode_change end
      const platform = KiloSession.resolvePlatform(ctx.sessionID) // kilocode_change - preserve parent attribution across task creation/resume
      // kilocode_change start - create a child session with inherited Kilo restrictions
      const nextSession =
        session ??
        (yield* sessions.create({
          parentID: ctx.sessionID,
          title: description + ` (@${next.name} subagent)`,
          agent: next.name,
          platform, // kilocode_change
          permission: childPermission, // kilocode_change - persist inherited Kilo ceilings and upstream child denies
          metadata: KiloTask.remember(undefined, selected.pin), // [fork] keep explicit task model choices
        }))
      // kilocode_change end
      // kilocode_change start - rebuild in-memory ancestry and inherit confinement after creation/resume
      KiloSession.register({ id: nextSession.id, parentID: ctx.sessionID, platform })
      yield* drain.link(nextSession.id, ctx.sessionID)
      yield* SandboxPolicy.inherit(ctx.sessionID, nextSession.id, fallback).pipe(
        Effect.provideService(Config.Service, config),
      )
      // kilocode_change end

      const metadata = {
        parentSessionId: ctx.sessionID,
        sessionId: nextSession.id,
        model,
        ...(variant === undefined ? {} : { variant }), // kilocode_change
        ...(runInBackground ? { background: true } : {}),
      }

      yield* ctx.metadata({
        title: description, // kilocode_change
        metadata,
      })

      const runTask = Effect.fn("TaskTool.runTask")(
        function* () {
          const parts = yield* ops.resolvePromptParts(prompt) // kilocode_change
          KiloSessionProcessor.markReviewTelemetry(parts, params.command) // kilocode_change - carry review command into child session telemetry
          // kilocode_change start
          const initial = yield* ops.prompt({
            messageID: MessageID.ascending(),
            sessionID: nextSession.id,
            model: {
              modelID: model.modelID,
              providerID: model.providerID,
            },
            variant, // kilocode_change
            agent: next.name,
            tools: {
              question: false, // kilocode_change - subagents cannot prompt the user directly
              ...(canTodo ? {} : { todowrite: false }),
              ...(canTask ? {} : { task: false }),
              ...(canOrchestrate ? {} : { agent_manager: false }),
              ...Object.fromEntries((cfg.experimental?.primary_tools ?? []).map((item) => [item, false])),
            },
            parts,
          })
          yield* drain.wait(nextSession.id)
          const latest = (yield* sessions.messages({ sessionID: nextSession.id, limit: 1 })).at(-1)
          const result = latest?.info.role === "assistant" && latest.info.id > initial.info.id ? latest : initial
          // kilocode_change end
          // kilocode_change start - expose terminal child assistant errors through the task tool boundary,
          // including the resumable task_id so the parent agent can continue the subagent (#11620)
          if (result.info.role === "assistant" && result.info.error) {
            return yield* Effect.fail(new Error(`${errorMessage(result.info.error)}\n${resumeHint(nextSession.id)}`))
          }
          const failed = result.parts.findLast((item) => item.type === "tool" && item.state.status === "error")
          if (failed?.type === "tool" && failed.state.status === "error") {
            return yield* Effect.fail(new Error(`${failed.state.error}\n${resumeHint(nextSession.id)}`))
          }
          // kilocode_change end
          // kilocode_change start - ignore synthetic/ignored/empty text parts (e.g. the memory marker) when picking the task result (#13469)
          return (
            result.parts
              .filter((item): item is MessageV2.TextPart => item.type === "text")
              .findLast((item) => !item.synthetic && !item.ignored && item.text.length > 0)?.text ?? ""
          )
          // kilocode_change end
        },
        Effect.ensuring(KiloTaskBackgroundProcess.finish(nextSession.id)),
      ) // kilocode_change - transfer inherited processes when the child run ends

      // kilocode_change start - inject completed background task results into the parent session
      const inject = Effect.fn("TaskTool.injectBackgroundResult")(function* (
        state: "completed" | "error",
        text: string,
      ) {
        const currentParent = yield* sessions.get(ctx.sessionID)
        yield* ops.prompt({
          sessionID: ctx.sessionID,
          agent: currentParent.agent ?? ctx.agent,
          model: currentParent.model
            ? { providerID: currentParent.model.providerID, modelID: currentParent.model.id }
            : source,
          variant: currentParent.model ? currentParent.model.variant : reasoning,
          parts: [
            {
              type: "text",
              synthetic: true,
              metadata: { background: true, sourceMessageID: ctx.messageID }, // [fork] link synthetic replies to their originating assistant turn
              text: renderOutput({
                sessionID: nextSession.id,
                state,
                summary:
                  state === "completed"
                    ? `Background task completed: ${description}`
                    : `Background task failed: ${description}`,
                text,
              }),
            },
          ],
        })
      })
      // kilocode_change end

      // kilocode_change start - [fork] background costs and root snapshot settlement are invocation-scoped
      let notified = false
      const notify = Effect.fn("TaskTool.notifyBackgroundResult")((jobID: string) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            if (notified) return
            notified = true
            const start = (settle: Effect.Effect<void>) =>
              Effect.gen(function* () {
                const owner = yield* Scope.fork(scope, "parallel")
                const release = yield* drain.hold(ctx.sessionID)
                yield* Scope.addFinalizer(owner, Effect.sync(release))
                const wait = background.wait({ id: jobID }).pipe(
                  // [fork] release the snapshot-gate observer as soon as the
                  // settlement arrives; holding it until the injected wake turn finishes made a
                  // resume issued during that turn arm no waiter and lose its settlement.
                  Effect.tap(() => settle),
                  Effect.flatMap((result) =>
                    Effect.gen(function* () {
                      if (
                        result.info &&
                        (yield* KiloTask.claimSettlement(delivered, jobID, result.info.started_at, "event"))
                      ) {
                        yield* KiloTaskSettlement.publish({
                          sessionID: nextSession.id,
                          status: result.info.status,
                          startedAt: result.info.started_at,
                        })
                      }
                      if (result.info && !(yield* KiloTask.claimSettlement(delivered, jobID, result.info.started_at)))
                        return
                      if (result.info && ops.snapshot)
                        yield* ops.snapshot
                          .checkpoint({ messageID: ctx.messageID, append: true })
                          .pipe(Effect.catchCause(() => Effect.void))
                      if (result.info?.status === "completed")
                        return yield* inject("completed", result.info.output ?? "")
                      if (result.info?.status === "error") return yield* inject("error", result.info.error ?? "")
                      if (result.info?.status === "cancelled") return
                      return yield* Effect.die(new Error("Background task result is unavailable"))
                    }),
                  ),
                  Effect.interruptible,
                  Effect.catchCause((cause) =>
                    Cause.hasInterruptsOnly(cause)
                      ? Effect.void
                      : events.publish(Session.Event.Error, {
                          sessionID: ctx.sessionID,
                          error: new MessageV2.APIError({
                            message: "Failed to deliver background task result",
                            isRetryable: false,
                          }).toObject(),
                        }),
                  ),
                  Effect.ensuring(Scope.close(owner, Exit.void)),
                  Effect.ensuring(settle),
                )
                const fork = yield* Effect.exit(Effect.forkIn(wait, scope, { startImmediately: true }))
                if (Exit.isFailure(fork)) {
                  yield* Scope.close(owner, Exit.void)
                  return yield* Effect.failCause(fork.cause)
                }
              })
            if (ops.snapshot) yield* ops.snapshot.observe(jobID, start)
            else yield* start(Effect.void)
          }),
        ),
      )

      const withCostPropagation = <A, E, R>(task: Effect.Effect<A, E, R>) =>
        Effect.acquireUseRelease(
          KiloCostPropagation.childCost(sessions, nextSession.id),
          () => task,
          (costBefore) =>
            Effect.gen(function* () {
              const costAfter = yield* KiloCostPropagation.childCost(sessions, nextSession.id)
              yield* KiloCostPropagation.propagate(sessions, ctx.sessionID, ctx.messageID, costAfter - costBefore).pipe(
                Effect.provideService(Database.Service, database),
              )
            }),
        )

      const backgroundRun = withCostPropagation(runTask().pipe(Effect.onInterrupt(() => ops.cancel(nextSession.id))))
      // kilocode_change end

      if (
        yield* background.extend({
          id: nextSession.id,
          // kilocode_change - extended background work also propagates its cost
          run: withCostPropagation(runTask().pipe(Effect.onInterrupt(() => ops.cancel(nextSession.id)))),
        })
      ) {
        yield* notify(nextSession.id) // kilocode_change - [fork] observe settlement after extending the running job
        return {
          title: description, // kilocode_change
          metadata: {
            ...metadata,
            background: true,
            jobId: nextSession.id,
          },
          output: renderOutput({
            sessionID: nextSession.id,
            state: "running",
            summary: "Background task updated",
            text: BACKGROUND_UPDATED,
          }),
        }
      }

      const foregroundCost = runInBackground
        ? undefined
        : yield* KiloCostPropagation.childCost(sessions, nextSession.id) // kilocode_change - snapshot before the foreground job starts
      // kilocode_change start
      const start = KiloTask.start(background, (id) => ops.cancel(id), runInBackground ? notify : undefined)
      const info = yield* start({
        // kilocode_change end
        id: nextSession.id,
        type: id,
        title: description, // kilocode_change
        metadata,
        // kilocode_change start
        onPromote: notify(nextSession.id).pipe(
          Effect.andThen(
            ctx.metadata({
              title: description,
              metadata: { ...metadata, background: true, jobId: nextSession.id },
            }),
          ),
        ),
        // kilocode_change end
        // kilocode_change - only the initial-background start needs its own cost bracket; the
        // foreground/promoted path below is already wrapped by the acquireUseRelease at the bottom of run()
        run: runInBackground ? backgroundRun : runTask().pipe(Effect.onInterrupt(() => ops.cancel(nextSession.id))),
      })

      function backgroundResult() {
        return {
          title: description, // kilocode_change
          metadata: {
            ...metadata,
            background: true,
            jobId: info.id,
          },
          output: renderOutput({
            sessionID: nextSession.id,
            state: "running",
            summary: "Background task started",
            text: BACKGROUND_STARTED,
          }),
        }
      }

      if (runInBackground) return backgroundResult() // kilocode_change

      const runCancel = yield* EffectBridge.make()
      const cancel = KiloTask.cancelForeground(background, nextSession.id, ops.cancel(nextSession.id)) // kilocode_change

      function onAbort() {
        runCancel.fork(cancel)
      }

      return yield* Effect.acquireUseRelease(
        // kilocode_change start - snapshot child cost so we propagate only the delta on resume (#6321)
        Effect.gen(function* () {
          ctx.abort.addEventListener("abort", onAbort)
          return foregroundCost ?? (yield* KiloCostPropagation.childCost(sessions, nextSession.id))
        }),
        // kilocode_change end
        () =>
          Effect.gen(function* () {
            const result = yield* Effect.raceFirst(
              background.wait({ id: nextSession.id }).pipe(Effect.map((waited) => waited.info)),
              background.waitForPromotion(nextSession.id),
            )
            // kilocode_change start - [fork] publish the final run, not a promoted/running snapshot
            if (
              result &&
              result.metadata?.background !== true &&
              (yield* KiloTask.claimSettlement(delivered, nextSession.id, result.started_at, "event"))
            ) {
              yield* KiloTaskSettlement.publish({
                sessionID: nextSession.id,
                status: result.status,
                startedAt: result.started_at,
              })
            }
            if (result?.metadata?.background === true) {
              yield* notify(info.id)
              return backgroundResult()
            }
            // kilocode_change end
            if (result?.status === "error") return yield* Effect.fail(new Error(result.error ?? "Task failed"))
            // kilocode_change start - only an explicit stop/delete cancels a task its parent still awaits;
            // without that reason, models treat the result as a failure and start a new subagent right away
            if (result?.status === "cancelled") {
              yield* ctx.metadata({ metadata: { ...metadata, interrupted: true } }) // [fork] keep the card after a user stop
              return yield* Effect.fail(new Error("Task cancelled by the user"))
            }
            // kilocode_change end
            return {
              title: description, // kilocode_change
              metadata,
              output: renderOutput({ sessionID: nextSession.id, state: "completed", text: result?.output ?? "" }),
            }
          }),
        // kilocode_change start - propagate subagent cost delta to parent on every exit path (#6321)
        (costBefore, exit) =>
          Effect.gen(function* () {
            if (Exit.hasInterrupts(exit))
              yield* KiloTask.cancelForeground(
                background,
                nextSession.id,
                Effect.all([cancel, background.cancel(nextSession.id)], { discard: true }),
              )
          }).pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                ctx.abort.removeEventListener("abort", onAbort)
                const costAfter = yield* KiloCostPropagation.childCost(sessions, nextSession.id).pipe(
                  Effect.catchTag("NotFoundError", () => Effect.succeed(costBefore)),
                )
                yield* KiloCostPropagation.propagate(
                  sessions,
                  ctx.sessionID,
                  ctx.messageID,
                  costAfter - costBefore,
                ).pipe(
                  Effect.provideService(Database.Service, database),
                  Effect.catchTag("NotFoundError", () => Effect.void),
                )
              }),
            ),
          ),
        // kilocode_change end
      )
    })

    // kilocode_change start
    return () =>
      Effect.gen(function* () {
        const cfg = yield* config.get()
        const selection = cfg.experimental?.task_model_selection === true
        return {
          description: [
            DESCRIPTION,
            KiloTask.usageDescription,
            ...(flags.experimentalBackgroundSubagents ? [BACKGROUND_DESCRIPTION] : []),
            ...(selection ? [KiloTask.modelDescription] : []),
            ...KiloTask.allowance(cfg), // [fork] list models allowed for task overrides
          ].join("\n\n"),
          parameters: Parameters,
          jsonSchema: ToolJsonSchema.fromSchema(
            Schema.Struct({
              ...BaseParameters.fields,
              ...(flags.experimentalBackgroundSubagents ? { background: Parameters.fields.background } : {}),
              ...(selection ? KiloTask.ModelFields : {}),
            }),
          ),
          execute: (
            params: Schema.Schema.Type<typeof Parameters>,
            ctx: Tool.Context,
          ): Effect.Effect<Tool.ExecuteResult> =>
            drain.track(ctx.sessionID, run(params, ctx).pipe(Effect.scoped)).pipe(Effect.orDie),
        }
      })
    // kilocode_change end
  }),
)
