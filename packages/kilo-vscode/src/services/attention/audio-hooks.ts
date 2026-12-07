// fork_change - new file
import * as path from "node:path"
import { Wildcard } from "@opencode-ai/core/util/wildcard"
import { SoundMapSilent } from "../../shared/sound-map" // fork_change
import type { CommandKind, CommandRule, RuleAction } from "./command-rules"

export const SoundTriggers = [
  "done",
  "subagent_done",
  "subagent_error",
  "question",
  "permission",
  "error",
  "buildSuccess",
  "buildFailure",
  "testSuccess",
  "testFailure",
  "typecheckSuccess",
  "typecheckFailure",
  "deployStart",
  "deployComplete",
  "commit",
  "prCreated",
  "backgroundDone",
  "backgroundFailed",
  "compaction",
  "intro",
] as const

export type SoundTrigger = (typeof SoundTriggers)[number]
export type SoundSource = "agent" | "tasks" | "terminal"
export type Cue = (trigger: SoundTrigger, source: SoundSource) => boolean
export type BaseTrigger = "done" | "question" | "permission" | "error"
export type BundledTrigger = BaseTrigger | "subagent_done" | "subagent_error"

const bundled = new Set<SoundTrigger>(["done", "subagent_done", "subagent_error", "question", "permission", "error"])
const command = new Set<SoundTrigger>([
  "buildSuccess",
  "buildFailure",
  "testSuccess",
  "testFailure",
  "typecheckSuccess",
  "typecheckFailure",
  "deployStart",
  "deployComplete",
  "commit",
  "prCreated",
])

export function isBundledTrigger(trigger: SoundTrigger): trigger is BundledTrigger {
  return bundled.has(trigger)
}

export function isCommandTrigger(trigger: SoundTrigger) {
  return command.has(trigger)
}

/** Command sounds honour the per-source switches; attention and process sounds do not. */
export function sourceAllowed(trigger: SoundTrigger, source: SoundSource, sources: readonly string[] | undefined) {
  if (!isCommandTrigger(trigger)) return true
  return sources?.includes(source) ?? true
}

export type { CommandKind } from "./command-rules"

export type ExitRule = "exact" | "success" | "silent"
export type CommandMatch = { kind: CommandKind; exit: ExitRule }
export type CommandOutcome = "success" | "failure"

const priority: Record<CommandKind, number> = {
  pr: 6,
  commit: 5,
  deploy: 4,
  test: 3,
  typecheck: 2,
  build: 1,
}

type Segment = { text: string; sep: string }

const separators = ["&&", "||", "|&"]

/** Splits a shell line into segments. Quotes are respected enough to keep separators inside them. */
function split(command: string): Segment[] {
  const out: Segment[] = []
  let text = ""
  let quote: string | undefined
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!
    if (quote) {
      text += char
      if (char === "\\" && quote === '"' && i + 1 < command.length) text += command[++i]
      else if (char === quote) quote = undefined
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      text += char
      continue
    }
    if (char === "\\" && i + 1 < command.length) {
      if (command[i + 1] === ";" && /[A-Za-z]:[\\/]/.test(text)) {
        text += char
        continue
      }
      text += char + command[++i]
      continue
    }
    const pair = command.slice(i, i + 2)
    const sep = separators.find((value) => value === pair)
    if (sep) {
      out.push({ text: text.trim(), sep })
      text = ""
      i++
      continue
    }
    if (char === "|" || char === ";" || char === "\n") {
      out.push({ text: text.trim(), sep: char })
      text = ""
      continue
    }
    if (char === "&") {
      // `2>&1` and `&>` are redirections, not background separators.
      const before = command[i - 1]
      const after = command[i + 1]
      if (before === ">" || after === ">") {
        text += char
        continue
      }
      out.push({ text: text.trim(), sep: char })
      text = ""
      continue
    }
    text += char
  }
  out.push({ text: text.trim(), sep: "" })
  return out
}

/** Splits one segment into words, dropping quote characters. */
function words(text: string): string[] {
  const out: string[] = []
  let word = ""
  let quote: string | undefined
  const flush = () => {
    if (!word) return
    out.push(word)
    word = ""
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!
    if (quote) {
      if (char === "\\" && quote === '"' && i + 1 < text.length) {
        word += char + text[++i]
        continue
      }
      if (char === quote) quote = undefined
      else word += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      flush()
      continue
    }
    word += char
  }
  flush()
  return out
}

function name(token: string | undefined) {
  const base = token?.split(/[\\/]/).pop() ?? ""
  return base.toLowerCase().replace(/\.(exe|cmd|bat)$/, "")
}

/** Normalises a command segment: drops leading assignments and reduces the program to its bare name. */
function key(text: string) {
  const tokens = words(text)
  while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]!)) tokens.shift()
  if (tokens.length) tokens[0] = name(tokens[0])
  return tokens.join(" ")
}

function action(text: string, rules: CommandRule[]): RuleAction | undefined {
  return rules.findLast((rule) => Wildcard.match(text, rule.pattern, true))?.action
}

function rule(segments: Segment[], index: number, actions: Array<RuleAction | undefined>): ExitRule {
  if (segments.some((segment) => segment.sep === "||")) return "silent"
  // Only separators after the selected command blur attribution. A pipe before it
  // leaves the selected command as the pipeline's last process (pipefail is out of scope).
  for (let i = index; i < segments.length - 1; i++) {
    const sep = segments[i]!.sep
    if (!sep) continue
    if (sep === ";" || sep === "\n") {
      // A trailing statement terminator has no command after it, so the exit is still the selected command's.
      const more = segments.slice(i + 1).some((segment) => segment.text.length > 0)
      if (!more) continue
    }
    if (sep !== "&&") return "silent"
  }
  const following = segments.slice(index + 1).some((segment) => segment.text.length > 0)
  if (following) return "success"
  // A failure before the selected command leaves no proof that the selected command ran.
  let previous = index - 1
  while (previous >= 0 && segments[previous]!.sep === "&&") {
    if (actions[previous] !== "setup") return "success"
    previous--
  }
  return "exact"
}

/** Finds the command segment whose exit code can be attributed to a build/test/deploy/commit/PR. */
export function classify(command: string, rules: CommandRule[]): CommandMatch | undefined {
  const segments = split(command)
  const actions = segments.map((segment) => action(key(segment.text), rules))
  let index = -1
  let kind: CommandKind | undefined
  for (let i = 0; i < actions.length; i++) {
    const value = actions[i]
    if (!value || value === "setup" || value === "none") continue
    if (!kind || priority[value] > priority[kind]) {
      index = i
      kind = value
    }
  }
  if (!kind) return undefined
  return { kind, exit: rule(segments, index, actions) }
}

export function outcome(match: CommandMatch, exit: number): CommandOutcome | undefined {
  if (match.exit === "silent") return undefined
  if (exit === 0) return "success"
  return match.exit === "exact" ? "failure" : undefined
}

export function triggerFor(kind: CommandKind, result: CommandOutcome): SoundTrigger | undefined {
  if (kind === "deploy") return result === "success" ? "deployComplete" : undefined
  if (kind === "commit") return result === "success" ? "commit" : undefined
  if (kind === "pr") return result === "success" ? "prCreated" : undefined
  if (result === "success") {
    if (kind === "build") return "buildSuccess"
    if (kind === "test") return "testSuccess"
    return "typecheckSuccess"
  }
  if (kind === "build") return "buildFailure"
  if (kind === "test") return "testFailure"
  return "typecheckFailure"
}

const nameKinds: Array<{ test: (word: string) => boolean; kind: CommandKind }> = [
  { test: (word) => word === "commit", kind: "commit" },
  { test: (word) => word === "deploy", kind: "deploy" },
  { test: (word) => word === "test" || word === "tests", kind: "test" },
  { test: (word) => word === "typecheck", kind: "typecheck" },
  { test: (word) => word === "build" || word === "rebuild", kind: "build" },
]

function groupKind(group: string | undefined): CommandKind | undefined {
  if (group === "build" || group === "rebuild") return "build"
  if (group === "test") return "test"
  return undefined
}

function nameKind(label: string | undefined): CommandKind | undefined {
  if (!label) return undefined
  const words = label.toLowerCase().split(/[^a-z0-9]+/)
  for (const entry of nameKinds) {
    if (words.some(entry.test)) return entry.kind
  }
  return undefined
}

/** Command text wins; a task group or name only fills in when the command is unrecognised. */
export function taskMatch(
  command: string | undefined,
  group: string | undefined,
  label: string | undefined,
  rules: CommandRule[],
) {
  const match = command ? classify(command, rules) : undefined
  if (match) return match
  if (command && split(command).some((segment) => action(key(segment.text), rules) === "none")) return undefined
  const kind = groupKind(group) ?? nameKind(label)
  return kind ? { kind, exit: "exact" as const } : undefined
}

export type PlainArg = string | { value: string }
export type PlainExecution =
  | { kind: "shell"; commandLine?: string; command?: PlainArg; args?: PlainArg[] }
  | { kind: "process"; process?: string; args?: PlainArg[] }
  | { kind: "npm"; script?: string }
  | { kind: "custom" }

function arg(value: PlainArg | undefined) {
  return typeof value === "string" ? value : (value?.value ?? "")
}

/** Extracts the executable command from a VS Code task execution, when one exists. */
export function taskCommand(execution: PlainExecution): string | undefined {
  if (execution.kind === "npm") return execution.script ? `npm run ${execution.script}` : undefined
  if (execution.kind === "custom") return undefined
  if (execution.kind === "shell") {
    if (execution.commandLine) return execution.commandLine
    if (!execution.command) return undefined
    return [arg(execution.command), ...(execution.args ?? []).map(arg)].filter(Boolean).join(" ")
  }
  if (!execution.process) return undefined
  return [execution.process, ...(execution.args ?? []).map(arg)].filter(Boolean).join(" ")
}

export type PlainPart = {
  id: string
  type: string
  tool?: string
  status?: string
  command?: string
  exit?: number | null
  /** The shell process actually started, so permission prompts and queueing stay silent. */
  started?: boolean
  auto?: boolean
}

const LIMIT = 1024

/** Deduplicates agent events that arrive more than once; state survives reconnects and clears on dispose. */
export class AudioHooks {
  private readonly seen = new Set<string>()
  private readonly started = new Set<string>()
  private readonly finished = new Set<string>()
  private readonly matches = new Map<string, CommandMatch | undefined>()
  private readonly processes = new Map<string, string>()

  constructor(private readonly rules: () => CommandRule[]) {}

  part(part: PlainPart): SoundTrigger | undefined {
    if (part.type === "compaction") return this.compaction(part)
    if (part.type !== "tool" || part.tool !== "bash") return undefined
    if (part.status === "pending" || part.status === "running") return this.start(part)
    if (part.status === "error") {
      this.remember(this.finished, part.id)
      return undefined
    }
    return this.complete(part)
  }

  private compaction(part: PlainPart) {
    if (part.auto !== true || this.finished.has(part.id)) return undefined
    this.remember(this.finished, part.id)
    return "compaction" as const
  }

  private start(part: PlainPart) {
    this.remember(this.seen, part.id)
    if (part.status !== "running" || part.started !== true || !part.command) return undefined
    if (this.started.has(part.id)) return undefined
    if (this.match(part)?.kind !== "deploy") return undefined
    this.remember(this.started, part.id)
    return "deployStart" as const
  }

  private complete(part: PlainPart) {
    if (part.status !== "completed" || this.finished.has(part.id)) return undefined
    this.remember(this.finished, part.id)
    if (!this.seen.has(part.id) || !part.command || typeof part.exit !== "number") return undefined
    const match = this.match(part)
    if (!match) return undefined
    const result = outcome(match, part.exit)
    return result ? triggerFor(match.kind, result) : undefined
  }

  private match(part: PlainPart) {
    if (!part.command) return undefined
    if (this.matches.has(part.id)) return this.matches.get(part.id)
    const match = classify(part.command, this.rules())
    this.matches.set(part.id, match)
    if (this.matches.size > LIMIT) {
      const first = this.matches.keys().next().value
      if (first !== undefined) this.matches.delete(first)
    }
    return match
  }

  process(info: { id: string; status: string }): SoundTrigger | undefined {
    const previous = this.processes.get(info.id)
    this.track(info.id, info.status)
    if (info.status !== "exited" && info.status !== "failed") return undefined
    if (!previous || previous === "exited" || previous === "failed" || previous === "stopped") return undefined
    return info.status === "exited" ? "backgroundDone" : "backgroundFailed"
  }

  deleted(id: string) {
    this.processes.delete(id)
  }

  reset() {
    this.seen.clear()
    this.started.clear()
    this.finished.clear()
    this.matches.clear()
    this.processes.clear()
  }

  private remember<T>(set: Set<T>, value: T) {
    if (set.has(value)) return
    set.add(value)
    if (set.size <= LIMIT) return
    const first = set.values().next().value
    if (first !== undefined) set.delete(first)
  }

  private track(id: string, status: string) {
    this.processes.set(id, status)
    if (this.processes.size <= LIMIT) return
    // Natural exits publish only an update, so the map is bounded like the part sets.
    const first = this.processes.keys().next().value
    if (first !== undefined) this.processes.delete(first)
  }
}

/** Resolves a map value against the configured folder and refuses relative paths that escape it. */
export function resolveSoundFile(dir: string, value: string): string | undefined {
  const target = value.trim()
  if (!target) return undefined
  if (path.isAbsolute(target)) return target
  if (!dir.trim()) return undefined
  const root = path.resolve(dir)
  const file = path.resolve(root, target)
  return file.startsWith(`${root}${path.sep}`) ? file : undefined
}

type SoundPlan = {
  silent?: boolean
  file?: string
  bundled?: BundledTrigger
  intro?: string
  missing?: string
  invalid?: string
  introMissing?: string
  introInvalid?: string
}

const PACK_PREFIX = "voice_pack/"

export function pick(dir: string, fallback: string, value: string, exists: (file: string) => boolean) {
  const primary = resolveSoundFile(dir, value)
  if (primary && exists(primary)) return { file: primary, found: true }
  const secondary = value.startsWith(PACK_PREFIX) ? resolveSoundFile(fallback, value) : undefined
  if (secondary && exists(secondary)) return { file: secondary, found: true }
  return { file: primary ?? secondary, found: false }
}

function introPlan(dir: string, map: Record<string, string>, exists: (file: string) => boolean, fallback = "") {
  const value = map.intro
  if (value === SoundMapSilent) return {}
  const picked = typeof value === "string" ? pick(dir, fallback, value, exists) : undefined
  if (picked?.found) return { intro: picked.file }
  if (picked?.file) return { introMissing: picked.file }
  if (typeof value === "string" && value.trim()) return { introInvalid: value }
  return {}
}

/**
 * Decides the files a cue would use. Pure so the intro/fallback rules can be
 * tested without playing anything; `exists` keeps filesystem access out.
 */
export function plan(
  trigger: SoundTrigger,
  dir: string,
  map: Record<string, string>,
  exists: (file: string) => boolean,
  fallback = "",
): SoundPlan {
  const value = map[trigger]
  if (value === SoundMapSilent) return { silent: true }
  const picked = typeof value === "string" ? pick(dir, fallback, value, exists) : undefined
  const file = picked?.file
  const found = picked?.found ?? false
  const missing = file && !found ? file : undefined
  const invalid = !file && typeof value === "string" && value.trim() ? value : undefined
  if (!found) {
    if (!isBundledTrigger(trigger)) return { silent: true, missing, invalid }
    return { bundled: trigger, missing, invalid }
  }
  return {
    file,
    ...(trigger !== "intro" && typeof value === "string" && value.startsWith(PACK_PREFIX)
      ? introPlan(dir, map, exists, fallback)
      : {}),
    missing,
    invalid,
  }
}
