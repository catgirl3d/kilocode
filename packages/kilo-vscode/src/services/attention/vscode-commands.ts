// fork_change - new file
import * as vscode from "vscode"
import {
  classify,
  outcome,
  taskCommand,
  taskMatch,
  triggerFor,
  type Cue,
  type PlainExecution,
  type SoundSource,
  type SoundTrigger,
} from "./audio-hooks"
import type { CommandRule } from "./command-rules"

// A task terminal may also raise shell integration events. VS Code exposes no
// shared id, and either side can fire first, so start/end are deduplicated in
// both directions by command text within a short window.
const DEDUPE_MS = 2000
const RECENT_LIMIT = 64

type Run = { command?: string; group?: string; label: string }
type Stamp = { at: number; source: SoundSource }
type Times = { start?: Stamp; end?: Stamp }

function plain(execution: vscode.Task["execution"], definition: vscode.TaskDefinition): PlainExecution {
  if (definition.type === "npm") {
    return { kind: "npm", script: typeof definition.script === "string" ? definition.script : undefined }
  }
  if (execution instanceof vscode.ShellExecution) {
    return { kind: "shell", commandLine: execution.commandLine, command: execution.command, args: execution.args }
  }
  if (execution instanceof vscode.ProcessExecution) {
    return { kind: "process", process: execution.process, args: execution.args }
  }
  return { kind: "custom" }
}

/** Claims a command+phase only after a source actually accepts the cue. */
export class CueGuard {
  private readonly fired = new Map<string, Times>()

  constructor(private readonly cue: Cue) {}

  clear() {
    this.fired.clear()
  }

  fire(trigger: SoundTrigger, source: SoundSource, command: string | undefined, phase: "start" | "end") {
    if (command && this.recent(command, phase, source)) return false
    if (!this.cue(trigger, source)) return false
    if (command) this.mark(command, phase, source)
    return true
  }

  private recent(command: string, phase: "start" | "end", source: SoundSource) {
    const stamp = this.fired.get(command)?.[phase]
    return stamp !== undefined && stamp.source !== source && Date.now() - stamp.at <= DEDUPE_MS
  }

  private mark(command: string, phase: "start" | "end", source: SoundSource) {
    const times = this.fired.get(command) ?? {}
    times[phase] = { at: Date.now(), source }
    this.fired.set(command, times)
    this.trim()
  }

  private trim() {
    const now = Date.now()
    for (const [command, times] of this.fired) {
      const last = Math.max(times.start?.at ?? 0, times.end?.at ?? 0)
      if (now - last > DEDUPE_MS) this.fired.delete(command)
    }
    while (this.fired.size > RECENT_LIMIT) {
      const first = this.fired.keys().next().value
      if (first === undefined) break
      this.fired.delete(first)
    }
  }
}

/** Watches VS Code tasks and integrated-terminal commands and turns them into command cues. */
export class CommandWatcher implements vscode.Disposable {
  private readonly runs = new Map<vscode.TaskExecution, Run>()
  private readonly seen = new WeakSet<vscode.TerminalShellExecution>()
  private readonly guard: CueGuard
  private readonly disposables: vscode.Disposable[]

  constructor(
    cue: Cue,
    private readonly rules: () => CommandRule[],
  ) {
    this.guard = new CueGuard(cue)
    this.disposables = [
      vscode.tasks.onDidStartTaskProcess((event) => this.startTask(event)),
      vscode.tasks.onDidEndTaskProcess((event) => this.endTask(event)),
      vscode.window.onDidStartTerminalShellExecution((event) => this.startShell(event)),
      vscode.window.onDidEndTerminalShellExecution((event) => this.endShell(event)),
    ]
  }

  dispose() {
    for (const disposable of this.disposables) disposable.dispose()
    this.runs.clear()
    this.guard.clear()
  }

  private startTask(event: vscode.TaskProcessStartEvent) {
    const task = event.execution.task
    // Agent Manager runs its own tasks; their process is already watched elsewhere.
    if (task.source === "Kilo Code" || task.isBackground) return
    const command = taskCommand(plain(task.execution, task.definition))
    this.runs.set(event.execution, { command, group: task.group?.id, label: task.name })
    if (taskMatch(command, task.group?.id, task.name, this.rules())?.kind === "deploy") {
      this.guard.fire("deployStart", "tasks", command, "start")
    }
  }

  private endTask(event: vscode.TaskProcessEndEvent) {
    const record = this.runs.get(event.execution)
    if (!record) return
    this.runs.delete(event.execution)
    if (event.exitCode === undefined) return
    const match = taskMatch(record.command, record.group, record.label, this.rules())
    if (!match) return
    const result = outcome(match, event.exitCode)
    if (!result) return
    const trigger = triggerFor(match.kind, result)
    if (trigger) this.guard.fire(trigger, "tasks", record.command, "end")
  }

  private startShell(event: vscode.TerminalShellExecutionStartEvent) {
    const execution = event.execution
    if (execution.commandLine.confidence === vscode.TerminalShellExecutionCommandLineConfidence.Low) return
    const command = execution.commandLine.value
    this.seen.add(execution)
    if (classify(command, this.rules())?.kind === "deploy") this.guard.fire("deployStart", "terminal", command, "start")
  }

  private endShell(event: vscode.TerminalShellExecutionEndEvent) {
    const execution = event.execution
    if (!this.seen.has(execution)) return
    const command = execution.commandLine.value
    if (event.exitCode === undefined) return
    const match = classify(command, this.rules())
    if (!match) return
    const result = outcome(match, event.exitCode)
    if (!result) return
    const trigger = triggerFor(match.kind, result)
    if (trigger) this.guard.fire(trigger, "terminal", command, "end")
  }
}
