import * as fs from "node:fs" // fork_change
import * as vscode from "vscode"
import type { SSEPayload } from "../cli-backend/sdk-sse-adapter"
import type { KiloConnectionService } from "../cli-backend/connection-service"
// fork_change start
import {
  AudioHooks,
  plan,
  sourceAllowed,
  type BaseTrigger,
  type Cue,
  type SoundSource,
  type SoundTrigger,
} from "./audio-hooks"
// fork_change end
import { defaults, type CommandRule, type RuleAction } from "./command-rules" // fork_change
import { playFileAfter, playSound, playSoundAfter, resolveSoundID, soundRoot } from "./sound" // fork_change
import { t } from "../i18n"
import { lines } from "./notice"

type Sync = Extract<SSEPayload, { type: "sync" }>
type Question = Extract<SSEPayload, { type: "question.asked" | "question.replied" | "question.rejected" }>
type Permission = Extract<SSEPayload, { type: "permission.asked" | "permission.replied" }>
type Asked = Extract<Permission, { type: "permission.asked" }>
type Status = Extract<SSEPayload, { type: "session.status" }>
type Session = Extract<SSEPayload, { type: "session.created" | "session.updated" }> // fork_change
type Close = Extract<SSEPayload, { type: "session.turn.close" }>
type Settled = Extract<SSEPayload, { type: "session.task.settled" }> // fork_change
type Error = Extract<SSEPayload, { type: "session.error" }>
// fork_change start
type Part = Extract<SSEPayload, { type: "message.part.updated" }>
type Background = Extract<SSEPayload, { type: "background_process.updated" }>
// fork_change end

export type AttentionNotice = {
  message: string
  workspace?: string
  session?: string
}

type Options = {
  approve?: (event: Asked, directory?: string) => boolean | Promise<boolean>
  details?: (sessionID: string, directory?: string) => Promise<Omit<AttentionNotice, "message"> | undefined>
  focused?: () => boolean
  visible?: (sessionID: string) => boolean
  os?: (notice: AttentionNotice) => void
  show?: (sessionID: string, directory?: string) => void | Promise<void>
  cue?: Cue // fork_change - test seam for the playback side effect
} // fork_change

// fork_change start - single playback entry point shared by agent events, tasks, and terminals.
export function cue(trigger: SoundTrigger, source: SoundSource, options: { force?: boolean } = {}): boolean {
  const config = vscode.workspace.getConfiguration("kilo-code.new.attention")
  if (!options.force && !config.get<boolean>("enabled", false)) return false
  if (
    !options.force &&
    !sourceAllowed(trigger, source, config.get<string[]>("soundSources", ["agent", "tasks", "terminal"]))
  )
    return false
  const dir = config.get<string>("soundDirectory", "") ?? ""
  const stored = config.get<Record<string, string>>("soundMap", {})
  const map = stored && typeof stored === "object" ? stored : {}
  const sound = plan(trigger, dir, map, (file) => fs.existsSync(file), soundRoot)
  if (sound.missing) console.warn("[Kilo New] custom notification sound is missing", { trigger, file: sound.missing })
  if (sound.invalid) {
    console.warn("[Kilo New] custom notification sound path is invalid", { trigger, value: sound.invalid })
  }
  if (sound.introMissing) {
    console.warn("[Kilo New] custom notification intro is missing", { intro: sound.introMissing })
  }
  if (sound.introInvalid) {
    console.warn("[Kilo New] custom notification intro path is invalid", { value: sound.introInvalid })
  }
  if (sound.silent) return false
  if (sound.file) {
    void playFileAfter(sound.file, sound.intro)
    return true
  }
  if (!sound.bundled) return false
  // Base triggers keep their bundled per-event sound when the map has no usable file.
  const bundled = sound.bundled === "subagent_error" ? "error" : sound.bundled
  void playSoundAfter(bundled, resolveSoundID(config.get<string>("sound", "default")), sound.intro)
  return true
}
// fork_change end

export function previewSound(value: string) {
  void playSound("default", resolveSoundID(value))
}

// fork_change start - command rules come from the built-in table and both settings layers
const ruleActions = new Set<RuleAction>(["build", "test", "typecheck", "deploy", "commit", "pr", "setup", "none"])

function entries(value: unknown): CommandRule[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return []
  return Object.entries(value).flatMap(([pattern, action]) =>
    typeof pattern === "string" && typeof action === "string" && ruleActions.has(action as RuleAction)
      ? [{ pattern, action: action as RuleAction }]
      : [],
  )
}

export function commandRules(): CommandRule[] {
  const config = vscode.workspace.getConfiguration("kilo-code.new.attention")
  const inspect = config.inspect<unknown>("commandRules")
  return [...defaults, ...entries(inspect?.globalValue), ...entries(inspect?.workspaceValue)]
}

/** The user layer only, as the settings editor stores it. */
export function userRules(): Record<string, RuleAction> {
  const inspect = vscode.workspace.getConfiguration("kilo-code.new.attention").inspect<unknown>("commandRules")
  return Object.fromEntries(entries(inspect?.globalValue).map((rule) => [rule.pattern, rule.action]))
}
// fork_change end

export class AttentionService implements vscode.Disposable {
  private readonly active = new Set<string>()
  private readonly goals = new Set<string>()
  // fork_change start - children survive reconnect: SSE history is not replayed, so a
  // child created during the gap stays unknown until its next session event.
  private readonly children = new Set<string>()
  // fork_change end
  private readonly errored = new Set<string>()
  private readonly settlements = new Set<string>() // fork_change
  // Error notifications held until the root turn closes, keyed by session.
  // Distinct from `errored`, which also covers manual aborts and only
  // suppresses the following "done".
  private readonly pending = new Map<string, string | undefined>()
  private readonly questions = new Set<string>()
  private readonly permissions = new Set<string>()
  private readonly hooks = new AudioHooks(commandRules) // fork_change
  private readonly unsubscribeEvent: () => void
  private readonly unsubscribeState: () => void

  constructor(
    connection: KiloConnectionService,
    private readonly opts: Options = {},
  ) {
    this.unsubscribeEvent = connection.onEvent((event, directory) => this.handle(event, directory))
    this.unsubscribeState = connection.onStateChange((state) => {
      if (state === "error" || state === "disconnected") this.reset()
    })
  }

  dispose() {
    this.unsubscribeEvent()
    this.unsubscribeState()
    this.reset()
    this.hooks.reset() // fork_change
  }

  private handle(event: SSEPayload, directory?: string) {
    if (event.type === "sync") return this.sync(event)
    if (event.type === "question.asked" || event.type === "question.replied" || event.type === "question.rejected") {
      return this.question(event, directory)
    }
    if (event.type === "permission.asked" || event.type === "permission.replied") {
      return this.permission(event, directory)
    }
    if (event.type === "session.deleted") return this.remove(event.properties.sessionID)
    if (event.type === "session.created" || event.type === "session.updated") return this.session(event) // fork_change
    if (event.type === "session.status") return this.status(event)
    if (event.type === "session.turn.close") return this.close(event, directory)
    if (event.type === "session.task.settled") return this.settled(event) // fork_change
    if (event.type === "session.error") return this.error(event)
    // fork_change start - command, background process, and compaction cues
    if (event.type === "message.part.updated") return this.part(event)
    if (event.type === "background_process.updated") return this.background(event)
    if (event.type === "background_process.deleted") return this.hooks.deleted(event.properties.processID)
    // fork_change end
  }

  private sync(event: Sync) {
    if (event.name === "session.deleted.1") return this.remove(event.data.sessionID)
    if (event.name !== "session.updated.1" && event.name !== "session.created.1") return
    this.track(event.data.sessionID, event.data.info.parentID) // fork_change
    if (!("metadata" in event.data.info)) return
    const goal = event.data.info.metadata?.["kilo.goal"]
    if (goal && typeof goal === "object" && "active" in goal && goal.active === true) {
      this.goals.add(event.data.sessionID)
      return
    }
    this.goals.delete(event.data.sessionID)
  }

  // fork_change start - command cues from subagent sessions stay silent
  private session(event: Session) {
    this.track(event.properties.sessionID, event.properties.info.parentID)
  }

  private track(sessionID: string, parentID: string | undefined) {
    if (parentID) this.children.add(sessionID)
    else this.children.delete(sessionID)
  }
  // fork_change end

  private remove(sessionID: string) {
    this.active.delete(sessionID)
    this.goals.delete(sessionID)
    this.children.delete(sessionID) // fork_change
    this.errored.delete(sessionID)
    for (const key of this.settlements) if (key.startsWith(`${sessionID}:`)) this.settlements.delete(key) // fork_change
    this.pending.delete(sessionID)
  }

  private question(event: Question, directory?: string) {
    if (event.type !== "question.asked") {
      this.questions.delete(event.properties.requestID)
      return
    }
    if (this.questions.has(event.properties.id)) return
    this.questions.add(event.properties.id)
    // fork_change start - child attention stays silent but still notifies
    this.notify("question", event.properties.sessionID, directory, !this.children.has(event.properties.sessionID))
    // fork_change end
  }

  private permission(event: Permission, directory?: string) {
    if (event.type !== "permission.asked") {
      this.permissions.delete(event.properties.requestID)
      return
    }
    const id = event.properties.id
    if (this.permissions.has(id)) return
    this.permissions.add(id)
    const alert = () => {
      if (!this.permissions.has(id)) return
      // fork_change start - child attention stays silent but still notifies
      this.notify("permission", event.properties.sessionID, directory, !this.children.has(event.properties.sessionID))
      // fork_change end
    }
    const approval = this.opts.approve?.(event, directory)
    if (approval === true) return
    if (approval === false || approval === undefined) return alert()
    void approval.then((handled) => {
      if (!handled) alert()
    }, alert)
  }

  private status(event: Status) {
    const sessionID = event.properties.sessionID
    if (event.properties.status.type !== "busy" && event.properties.status.type !== "retry") return
    this.active.add(sessionID)
    this.errored.delete(sessionID)
    this.pending.delete(sessionID)
  }

  private close(event: Close, directory?: string) {
    const sessionID = event.properties.sessionID
    if (!this.active.delete(sessionID)) return
    if (this.errored.delete(sessionID)) {
      // The sound already played when the error arrived; only the notification
      // waits here, so a retry that recovers never shows a "task failed" toast.
      const held = this.pending.has(sessionID)
      const dir = this.pending.get(sessionID) ?? directory
      this.pending.delete(sessionID)
      if (held && event.properties.parentID === undefined) this.deliver("error", sessionID, dir)
      return
    }
    if (event.properties.reason !== "completed") return
    if (event.properties.parentID !== undefined || this.goals.has(sessionID)) return
    this.notify("done", sessionID, directory)
  }

  private error(event: Error) {
    const sessionID = event.properties.sessionID
    if (!sessionID || !this.active.has(sessionID)) return
    // fork_change start - child failures report through their settlement sound
    if (this.children.has(sessionID)) return
    // fork_change end
    this.errored.add(sessionID)
    if (event.properties.error?.name === "MessageAbortedError") return
    this.notify("error", sessionID)
  }

  // fork_change start - task job settlement sound
  private settled(event: Settled) {
    const { sessionID, startedAt, status } = event.properties
    const key = `${sessionID}:${startedAt}`
    if (this.settlements.has(key)) return
    this.settlements.add(key)
    if (status === "completed") {
      this.emit("subagent_done", "agent")
      return
    }
    if (status !== "error") return
    this.emit("subagent_error", "agent")
  }
  // fork_change end

  // fork_change start - tool part updates are frequent, so narrow before any config read
  private part(event: Part) {
    const sessionID = event.properties.sessionID
    const part = event.properties.part
    if (part.type === "compaction") {
      const trigger = this.hooks.part({ id: part.id, type: "compaction", auto: part.auto })
      this.emitPart(sessionID, trigger)
      return
    }
    if (part.type !== "tool" || part.tool !== "bash") return
    const state = part.state
    const exit = state.status === "completed" ? state.metadata.exit : undefined
    const trigger = this.hooks.part({
      id: part.id,
      type: "tool",
      tool: part.tool,
      status: state.status,
      command: typeof state.input.command === "string" ? state.input.command : undefined,
      exit: typeof exit === "number" ? exit : exit === null ? null : undefined,
      started: state.status === "running" ? state.metadata?.output !== undefined : false,
    })
    this.emitPart(sessionID, trigger)
  }

  /** Tool-part cues are root work; a subagent reports through its own settlement sound. */
  private emitPart(sessionID: string, trigger: SoundTrigger | undefined) {
    if (!trigger) return
    if (this.children.has(sessionID)) return
    this.emit(trigger, "agent")
  }

  private background(event: Background) {
    if (this.children.has(event.properties.info.sessionID)) return
    const trigger = this.hooks.process({ id: event.properties.info.id, status: event.properties.info.status })
    if (trigger) this.emit(trigger, "agent")
  }
  // fork_change end

  // fork_change start
  private notify(sound: BaseTrigger, sessionID: string, directory?: string, audible = true) {
    // fork_change end
    if (audible) this.emit(sound, "agent") // fork_change
    this.announce(sound, sessionID, directory)
  }

  // fork_change start
  private emit(trigger: SoundTrigger, source: SoundSource) {
    return (this.opts.cue ?? cue)(trigger, source)
  }
  // fork_change end

  // fork_change start
  private announce(sound: BaseTrigger, sessionID: string, directory?: string) {
    // fork_change end
    // Hold errors back: `session.error` also fires for transient failures that
    // a retry recovers from, and only the closing root turn proves otherwise.
    if (sound === "error") {
      this.pending.set(sessionID, directory)
      return
    }
    this.deliver(sound, sessionID, directory)
  }

  // fork_change start
  private deliver(sound: BaseTrigger, sessionID: string, directory?: string) {
    // fork_change end
    const text = this.text(sound)
    if (!text) return
    const initial = this.channels(sessionID)
    if (!initial.os && !initial.vscode) return
    const send = (extra?: Omit<AttentionNotice, "message">) => {
      // Re-read the channels: resolving details is async, so focus and the visible session may have changed.
      const channels = this.channels(sessionID)
      if (!channels.os && !channels.vscode) return
      const notice = { message: text, ...extra }
      // Both can fire together: the OS toast is a transient, informational ping
      // for when the user isn't looking at any window, while the VS Code
      // notification persists as an actionable "Show" entry for whenever they
      // return to the editor, regardless of whether the OS toast also fired.
      if (channels.os) this.opts.os?.(notice)
      if (channels.vscode) this.message(sound, notice, sessionID, directory)
    }
    const details = this.opts.details?.(sessionID, directory)
    if (!details) return send()
    void details.then(send, () => send())
  }

  /** Picks which delivery channels should fire; independently, both, one, or neither. */
  private channels(sessionID: string) {
    const config = vscode.workspace.getConfiguration("kilo-code.new.attention")
    const focused = this.opts.focused?.() ?? vscode.window.state.focused
    // `os` is only wired up on hosts that can deliver a native notification, so other platforms fall through.
    const os = Boolean(this.opts.os) && config.get<boolean>("OSNotifications", false) && !focused
    // Independent of focus: this asks whether the exact session is already the
    // one in view, not whether the window has OS focus.
    const panel = config.get<boolean>("notifications", false) && !this.opts.visible?.(sessionID)
    return { os, vscode: panel }
  }

  // fork_change start
  private text(sound: BaseTrigger) {
    // fork_change end
    const key =
      sound === "done"
        ? "kilocode:attention.done"
        : sound === "question"
          ? "kilocode:attention.question"
          : sound === "permission"
            ? "kilocode:attention.permission"
            : sound === "error"
              ? "kilocode:attention.error"
              : undefined
    return key ? t(key) : undefined
  }

  // fork_change start
  private message(sound: BaseTrigger, notice: AttentionNotice, sessionID: string, directory?: string) {
    // fork_change end
    const show = t("kilocode:attention.show")
    // Same fields as the native toast; a workbench notification is plaintext,
    // so they are joined inline instead of on their own rows.
    const [head, ...rest] = lines(notice)
    const text = [head, rest.join(" | ")].filter(Boolean).join(" ")
    const alert =
      sound === "error"
        ? vscode.window.showErrorMessage(text, show)
        : sound === "permission"
          ? vscode.window.showWarningMessage(text, show)
          : vscode.window.showInformationMessage(text, show)
    void alert.then((value) => {
      if (value === show) void this.opts.show?.(sessionID, directory)
    })
  }

  private reset() {
    this.active.clear()
    this.goals.clear()
    this.errored.clear()
    this.settlements.clear() // fork_change
    this.pending.clear()
    this.questions.clear()
    this.permissions.clear()
  }
}
