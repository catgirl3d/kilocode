// Measures the provider prompt-cache prefix across normal, memory-change, and background-task flows.
// Usage: bun run script/kilocode/prompt-cache-bench.ts run --label <name> [--real <provider>/<model>]
//        bun run script/kilocode/prompt-cache-bench.ts compare --base <label> --head <label>
// Offline mode is hermetic. Real mode uses the normal account and costs about eight requests of ~50k tokens.
import path from "path"
import { createHash } from "crypto"
import { lstat, mkdir, realpath, rm } from "fs/promises"
import { homedir, tmpdir } from "os"
import { KiloMemory } from "../../packages/kilo-memory/src/effect/index.ts"

const root = path.resolve(import.meta.dir, "../..")
const outputRoot = path.join(root, ".kilo-dev", "prompt-cache-bench")
const encoder = new TextEncoder()
const reservedLabels = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
])

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export type RenderParts = {
  system: string
  tools: string
  messages: string
}

export const requiredLabels = [
  "A1 first turn",
  "A2 second turn",
  "A3 third turn",
  "B1 new session, changed memory",
  "C1 background task, then completion notice",
  "C2 user returns after notice",
  "C background task",
  "C child request",
  "C completion notice",
] as const

export type BenchExitInput = {
  complete: boolean
  required: { label: string; observed: number; minimum: number }[]
  pairs: {
    label?: string
    previousFullyReused: boolean
    sameSession?: boolean
    missing?: boolean
    shared_pct?: number
  }[]
  cross: { system: boolean; tools: boolean }
  memoryChanged: boolean
}

export function longestCommonPrefix(left: Uint8Array, right: Uint8Array) {
  const max = Math.min(left.byteLength, right.byteLength)
  let index = 0
  while (index < max && left[index] === right[index]) index++
  return index
}

export function breakSegment(prev: RenderParts, next: RenderParts) {
  if (prev.system !== next.system) return "system" as const
  if (prev.tools !== next.tools) return "tools" as const
  if (prev.messages !== next.messages) return "messages" as const
  return undefined
}

export function sessionKey(body: Record<string, unknown>) {
  const list = Array.isArray(body.messages) ? body.messages : []
  const first = list.find((item) => record(item) && item.role === "user")
  if (!record(first)) return ""
  return contentTextWithoutMemory(first.content).split("\n")[0]?.slice(0, 120) ?? ""
}

export function validLabel(label: string) {
  const first = label.split(".")[0]?.toUpperCase()
  return (
    /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(label) &&
    label !== "." &&
    label !== ".." &&
    !reservedLabels.has(first ?? "")
  )
}

export function offlineExit(input: BenchExitInput) {
  if (!input.complete || input.required.length === 0 || input.pairs.length === 0) return 1
  if (
    input.required.length !== requiredLabels.length ||
    requiredLabels.some((label) => !input.required.some((step) => step.label === label))
  )
    return 1
  if (input.required.some((step) => step.observed < step.minimum)) return 1
  if (!input.pairs.every((pair) => pair.sameSession === false || (pair.previousFullyReused && !pair.missing))) return 1
  if (!input.cross.system || !input.cross.tools) return 1
  if (!input.memoryChanged) return 1
  return 0
}

export function compareExit(base: BenchExitInput, head: BenchExitInput) {
  if (offlineExit(base) !== 0 || offlineExit(head) !== 0) return 1
  const labels = new Set([
    ...base.pairs.map((pair) => pair.label).filter((label): label is string => label != null),
    ...head.pairs.map((pair) => pair.label).filter((label): label is string => label != null),
  ])
  for (const label of labels) {
    const before = base.pairs.find((pair) => pair.label === label)
    const after = head.pairs.find((pair) => pair.label === label)
    if (!after || after.missing) return 1
    if (after.sameSession !== false && (after.shared_pct ?? 0) < (before?.shared_pct ?? 0)) return 1
  }
  return 0
}

type Model = {
  providerID: string
  modelID: string
}

type Message = Record<string, unknown>

type Step = {
  label: string
  session: string
  from: number
  to: number
  at: string
  usage?: Usage
}

type Usage = {
  requests: number
  input: number
  cacheRead: number
}

type Capture = {
  n: number
  body: Record<string, unknown>
  first: string
  parent: boolean
  parts: RenderParts
  render: string
}

type Pair = {
  label: string
  prev?: number
  next?: number
  shared_bytes?: number
  total_bytes?: number
  shared_pct?: number
  previousFullyReused: boolean
  sameSession?: boolean
  break?: "system" | "tools" | "messages"
  missing?: boolean
}

type RunData = {
  mode: "offline" | "real"
  label: string
  model: Model
  steps: Step[]
  sessions: { a: string; b: string; c: string }
  complete: boolean
}

type Report = BenchExitInput & {
  mode: "offline" | "real"
  label: string
  layout?: {
    request: number
    system_bytes: number
    tools_bytes: number
    tools_count: number
    tools_sha: string
    system_sha: string
    conversation_bytes: number
    memory: { in: "system" | "messages" | "none"; offset: number }
    env_shell_line: boolean
  }
  pairs: Pair[]
  steps: Step[]
  shells: { n: number; step: string; first: string; shell: boolean }[]
  error?: string
}

function contentText(content: unknown) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => {
      if (typeof part === "string") return part
      const item = record(part) ? part : undefined
      return typeof item?.text === "string" ? item.text : JSON.stringify(part)
    })
    .join("\n")
}

function contentTextWithoutMemory(content: unknown) {
  if (typeof content === "string") {
    if (!content.startsWith("<kilo_memory>")) return content
    return content.replace(/^<kilo_memory>[\s\S]*?<\/kilo_memory>\s*/, "")
  }
  if (!Array.isArray(content)) return ""
  return content
    .filter((part) => {
      const item = record(part) ? part : undefined
      return !item || typeof item.text !== "string" || !item.text.startsWith("<kilo_memory>")
    })
    .map((part) => (record(part) ? part.text : part))
    .filter((part): part is string => typeof part === "string")
    .join("\n")
}

function messageList(body: Record<string, unknown>) {
  return Array.isArray(body.messages) ? body.messages : []
}

function render(body: Record<string, unknown>): RenderParts {
  const msgs = messageList(body)
  const system = msgs
    .filter((message) => record(message) && message.role === "system")
    .map((message) => contentText(message.content))
    .join("\n")
  const rest = msgs.filter((message) => !record(message) || message.role !== "system")
  const tools = JSON.stringify(body.tools ?? [])
  const messages = rest.map((message) => JSON.stringify(message)).join("\n")
  return { system, tools, messages }
}

function rendered(parts: RenderParts) {
  return `${parts.system}\n\u0001TOOLS${parts.tools}\n\u0001MSGS${parts.messages}`
}

function captureBody(body: Record<string, unknown>, n: number): Capture {
  const parts = render(body)
  const first = sessionKey(body)
  return {
    n,
    body,
    first,
    parent: !first.startsWith("```kilo-memory-evidence-v1") && !first.startsWith("Reply with the single word done"),
    parts,
    render: rendered(parts),
  }
}

function safe(value: unknown, key?: string): unknown {
  if (key && /authorization|apikey|secret|token|header/i.test(key)) return "[redacted]"
  if (typeof value === "string") {
    return value.replace(
      /<kilo_memory>[\s\S]*?<\/kilo_memory>\s*/g,
      "<kilo_memory>\nSynthetic memory fixture.\n</kilo_memory>\n\n",
    )
  }
  if (Array.isArray(value)) return value.map((item) => safe(item))
  if (!record(value)) return value
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, safe(item, name)]))
}

function publicBody(body: Record<string, unknown>) {
  const copy = safe(body)
  if (!record(copy)) throw new Error("sanitized capture was not an object")
  const list = Array.isArray(copy.messages) ? copy.messages : []
  copy.messages = list.map((message) => {
    if (!record(message) || message.role !== "system") return message
    return { ...message, content: "Synthetic system prompt." }
  })
  return copy
}

function bytes(value: string) {
  return Buffer.byteLength(value)
}

function comparePair(label: string, prev: Capture | undefined, next: Capture | undefined, sameSession = true): Pair {
  if (!prev || !next) return { label, missing: true, previousFullyReused: false, sameSession }
  const before = encoder.encode(prev.render)
  const after = encoder.encode(next.render)
  const shared = longestCommonPrefix(before, after)
  const total = after.byteLength
  const full = shared >= before.byteLength
  return {
    label,
    prev: prev.n,
    next: next.n,
    shared_bytes: shared,
    total_bytes: total,
    shared_pct: Math.round((1000 * shared) / total) / 10,
    previousFullyReused: full,
    sameSession,
    ...(full ? {} : { break: breakSegment(prev.parts, next.parts) }),
  }
}

function memoryLocation(item: Capture) {
  const systemAt = item.parts.system.indexOf("kilo-memory-v1")
  if (systemAt >= 0) return { in: "system" as const, offset: systemAt }
  const messageAt = item.parts.messages.indexOf("kilo-memory-v1")
  if (messageAt >= 0) return { in: "messages" as const, offset: messageAt }
  return { in: "none" as const, offset: -1 }
}

function memoryText(item: Capture | undefined) {
  if (!item) return undefined
  const match = `${item.parts.system}\n${item.parts.messages}`.match(/<kilo_memory>[\s\S]*?<\/kilo_memory>/)
  return match?.[0]
}

function hasBackgroundTaskCall(body: Record<string, unknown>) {
  return messageList(body).some((message) => {
    if (!record(message) || message.role !== "assistant" || !Array.isArray(message.tool_calls)) return false
    return message.tool_calls.some((call) => {
      if (!record(call) || !record(call.function) || call.function.name !== "task") return false
      return typeof call.function.arguments === "string" && call.function.arguments.includes('"background":true')
    })
  })
}

function hasCompletionNotice(body: Record<string, unknown>) {
  return messageList(body).some(
    (message) =>
      record(message) && message.role === "user" && contentText(message.content).includes("Background task completed"),
  )
}

function analyze(run: RunData, records: Capture[]): Report {
  const groups = run.steps.map((step) => ({
    ...step,
    records: records.filter((record) => record.n >= step.from && record.n <= step.to && record.parent),
  }))
  const all = groups.flatMap((group) => group.records.map((record) => ({ step: group.label, record })))
  const firstA = groups.find((group) => group.label === "A1 first turn")?.records.at(0)
  const firstB = groups.find((group) => group.label === "B1 new session, changed memory")?.records.at(0)
  const sessionA = groups.filter((group) => group.label.startsWith("A")).flatMap((group) => group.records)
  const sessionC = groups.filter((group) => group.label.startsWith("C")).flatMap((group) => group.records)
  const pairs: Pair[] = []
  for (const [index, next] of sessionA.slice(1).entries()) {
    pairs.push(comparePair(`A: request ${index + 1} -> ${index + 2} (same session)`, sessionA[index], next))
  }
  pairs.push(comparePair("B1 vs A1: new session after memory change (cold start)", firstA, firstB, false))
  for (const [index, next] of sessionC.slice(1).entries()) {
    pairs.push(comparePair(`C: request ${index + 1} -> ${index + 2}`, sessionC[index], next))
  }
  const cGroup = groups.find((group) => group.label === "C1 background task, then completion notice")
  const cRecords = cGroup ? records.filter((record) => record.n >= cGroup.from && record.n <= cGroup.to) : []
  const task = cRecords.some((record) => hasBackgroundTaskCall(record.body))
  const child = cRecords.filter((record) => record.first.startsWith("Reply with the single word done.")).length
  const notice = cRecords.some((record) => hasCompletionNotice(record.body))
  const required = requiredLabels.map((label) => {
    if (label === "C background task") return { label, observed: task ? 1 : 0, minimum: 1 }
    if (label === "C child request") return { label, observed: child, minimum: 1 }
    if (label === "C completion notice") return { label, observed: notice ? 1 : 0, minimum: 1 }
    const group = groups.find((item) => item.label === label)
    return { label, observed: group?.records.length ?? 0, minimum: label.startsWith("C1") ? 3 : 1 }
  })
  const cross = {
    system: !!firstA && !!firstB && firstA.parts.system === firstB.parts.system,
    tools: !!firstA && !!firstB && firstA.parts.tools === firstB.parts.tools,
  }
  const beforeMemory = memoryText(firstA)
  const afterMemory = memoryText(firstB)
  const memoryChanged = beforeMemory != null && afterMemory != null && beforeMemory !== afterMemory
  return {
    mode: run.mode,
    label: run.label,
    complete: required.every((step) => step.observed >= step.minimum),
    required,
    pairs,
    cross,
    memoryChanged,
    steps: run.steps,
    shells: all.map((item) => ({
      step: item.step,
      n: item.record.n,
      first: "[synthetic request]",
      shell: item.record.parts.system.includes("Default shell:"),
    })),
    ...(firstA
      ? {
          layout: {
            request: firstA.n,
            system_bytes: bytes(firstA.parts.system),
            tools_bytes: bytes(firstA.parts.tools),
            tools_count: Array.isArray(firstA.body.tools) ? firstA.body.tools.length : 0,
            tools_sha: createHash("sha1").update(firstA.parts.tools).digest("hex").slice(0, 12),
            system_sha: createHash("sha1").update(firstA.parts.system).digest("hex").slice(0, 12),
            conversation_bytes: bytes(firstA.parts.messages),
            memory: memoryLocation(firstA),
            env_shell_line: firstA.parts.system.includes("Default shell:"),
          },
        }
      : {}),
  }
}

function textChunk(content: string, done = false) {
  return `data: ${JSON.stringify({
    id: "capture",
    object: "chat.completion.chunk",
    created: 0,
    model: "capture",
    choices: [{ index: 0, delta: done ? {} : { role: "assistant", content }, finish_reason: done ? "stop" : null }],
    ...(done ? { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } : {}),
  })}\n\n`
}

function taskChunk() {
  const args = JSON.stringify({
    description: "bench background",
    prompt: "Reply with the single word done.",
    subagent_type: "general",
    background: true,
  })
  return [
    `data: ${JSON.stringify({
      id: "capture",
      object: "chat.completion.chunk",
      created: 0,
      model: "capture",
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [{ index: 0, id: "call_task", type: "function", function: { name: "task", arguments: args } }],
          },
          finish_reason: null,
        },
      ],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "capture",
      object: "chat.completion.chunk",
      created: 0,
      model: "capture",
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("")
}

function wantsBackground(body: Record<string, unknown>) {
  const msgs = messageList(body)
  const hasToolResult = msgs.some((message) => {
    if (!record(message)) return false
    return message.role === "tool" || JSON.stringify(message).includes("<task")
  })
  const last = msgs.findLast((message) => record(message) && message.role === "user")
  return !hasToolResult && contentTextWithoutMemory(record(last) ? last.content : undefined).includes("BGTASK")
}

function startCapture() {
  const records: Record<string, unknown>[] = []
  let count = 0
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/health") return Response.json({ ok: true })
      if (url.pathname === "/count") return Response.json({ count })
      const raw = await request.json()
      if (!record(raw)) throw new Error("capture expected a JSON object")
      const body = raw
      count++
      records.push(body)
      const output = wantsBackground(body) ? taskChunk() : [textChunk("ok"), textChunk("", true)].join("")
      return new Response(output, { headers: { "content-type": "text/event-stream" } })
    },
  })
  return {
    server,
    get count() {
      return count
    },
    get records() {
      return records
    },
    url: `http://127.0.0.1:${server.port}`,
  }
}

function environment(rootDir: string, config: string) {
  return {
    ...process.env,
    KILO_TEST_HOME: path.join(rootDir, "home"),
    HOME: path.join(rootDir, "home"),
    USERPROFILE: path.join(rootDir, "home"),
    XDG_CONFIG_HOME: path.join(rootDir, "config"),
    XDG_DATA_HOME: path.join(rootDir, "data"),
    XDG_STATE_HOME: path.join(rootDir, "state"),
    XDG_CACHE_HOME: path.join(rootDir, "cache"),
    KILO_DISABLE_EXTERNAL_SKILLS: "1",
    KILO_DISABLE_CLAUDE_CODE: "1",
    KILO_DISABLE_MODELS_FETCH: "1",
    KILO_DISABLE_AUTOUPDATE: "1",
    KILO_DISABLE_PROJECT_CONFIG: "1",
    KILO_DISABLE_DEFAULT_PLUGINS: "1",
    KILO_PURE: "1",
    KILO_TELEMETRY_LEVEL: "off",
    KILO_CONFIG_CONTENT: config,
  }
}

async function drain(
  stream: ReadableStream<Uint8Array> | null,
  output: string[],
  ready: PromiseWithResolvers<string>,
  child: Bun.Subprocess,
) {
  if (!stream) return
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let pending = ""
  while (true) {
    const next = await reader.read()
    if (next.done) break
    pending += decoder.decode(next.value, { stream: true })
    const lines = pending.split(/\r?\n/)
    pending = lines.pop() ?? ""
    for (const line of lines) {
      output.push(line)
      const match = line.match(/listening on (http:\/\/[^\s]+)/)
      if (match) ready.resolve(match[1]!)
    }
  }
  if (pending) output.push(pending)
  if (child.exitCode != null) ready.reject(new Error(`backend exited before readiness: ${child.exitCode}`))
}

async function startBackend(env: Record<string, string | undefined>) {
  const child = Bun.spawn(
    [
      process.execPath,
      "run",
      "--cwd",
      "packages/opencode",
      "--conditions=browser",
      "src/index.ts",
      "serve",
      "--port",
      "0",
      "--hostname",
      "127.0.0.1",
    ],
    { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true },
  )
  const ready = Promise.withResolvers<string>()
  const stdout: string[] = []
  const stderr: string[] = []
  const output = Promise.all([drain(child.stdout, stdout, ready, child), drain(child.stderr, stderr, ready, child)])
  const timer = setTimeout(() => ready.reject(new Error("backend readiness timeout")), 120_000)
  try {
    const url = await ready.promise
    return { child, url, output, stdout, stderr }
  } catch (error) {
    child.kill()
    await child.exited
    await output
    throw new Error("backend failed before readiness", { cause: error })
  } finally {
    clearTimeout(timer)
  }
}

async function stopBackend(backend: Awaited<ReturnType<typeof startBackend>> | undefined) {
  if (!backend) return
  if (backend.child.exitCode == null) backend.child.kill()
  const exited = await Promise.race([backend.child.exited.then(() => true), Bun.sleep(10_000).then(() => false)])
  if (!exited) {
    backend.child.kill()
    await backend.child.exited
    throw new Error("backend cleanup timeout")
  }
  const output = await Promise.race([backend.output.then(() => true), Bun.sleep(10_000).then(() => false)])
  if (!output) throw new Error("backend output cleanup timeout")
}

async function removeTemp(target: string) {
  try {
    await rm(target, { recursive: true, force: true })
    return true
  } catch (error) {
    console.error(`temporary cleanup failed: ${error instanceof Error ? error.name : "Error"}`)
    return false
  }
}

async function artifactDir(label: string) {
  if (!validLabel(label)) throw new Error("unsafe output label")
  const target = path.join(outputRoot, label)
  try {
    const stat = await lstat(target)
    if (stat.isSymbolicLink()) throw new Error("unsafe output label")
    if (path.resolve(await realpath(target)) !== path.resolve(target)) throw new Error("unsafe output label")
  } catch (error) {
    if (record(error) && error.code === "ENOENT") return target
    throw new Error("unsafe output label", { cause: error })
  }
  return target
}

function git(args: string[], cwd: string) {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe", windowsHide: true })
  if (result.exitCode !== 0) throw new Error("synthetic git setup failed")
}

async function syntheticProject(rootDir: string) {
  const project = path.join(rootDir, "project")
  await mkdir(project, { recursive: true })
  await Bun.write(
    path.join(project, "README.md"),
    "# Synthetic cache bench\n\n" + "This is synthetic benchmark text.\n".repeat(330),
  )
  await Bun.write(
    path.join(project, "AGENTS.md"),
    "# Synthetic instructions\n\n" + "Use only the synthetic workspace.\n".repeat(270),
  )
  git(["init", "-q"], project)
  git(["config", "user.email", "bench@example.invalid"], project)
  git(["config", "user.name", "Synthetic Bench"], project)
  git(["add", "README.md", "AGENTS.md"], project)
  git(["commit", "-qm", "seed synthetic project"], project)
  return project
}

async function seedMemory(data: string, project: string) {
  const previous = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = data
  try {
    const memory = await KiloMemory.enable({ ctx: { directory: project, worktree: project } })
    const ops = Array.from({ length: 150 }, (_, index) => ({
      action: "add" as const,
      key: `synthetic_fact_${String(index + 1).padStart(3, "0")}`,
      text: `Synthetic fact ${index + 1}. ${"This fact exists only to make the prompt-cache fixture deterministic. ".repeat(4)}`,
    }))
    for (const batch of Array.from({ length: Math.ceil(ops.length / 16) }, (_, index) =>
      ops.slice(index * 16, (index + 1) * 16),
    )) {
      await KiloMemory.apply({ root: memory.root, ops: batch })
    }
    return memory.root
  } finally {
    if (previous == null) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = previous
  }
}

async function json(response: Response) {
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
  return response.json()
}

function request(url: string, init?: RequestInit) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })
}

function headers(directory: string) {
  return { "content-type": "application/json", "x-kilo-directory": directory }
}

async function createSession(base: string, directory: string, title: string) {
  const query = `directory=${encodeURIComponent(directory)}`
  const response = await request(`${base}/session?${query}`, {
    method: "POST",
    headers: headers(directory),
    body: JSON.stringify({ title }),
  })
  const value = await json(response)
  if (!record(value) || typeof value.id !== "string") throw new Error("session response did not contain an id")
  return value.id
}

async function messages(base: string, directory: string, id: string) {
  const query = `directory=${encodeURIComponent(directory)}`
  const response = await request(`${base}/session/${id}/message?${query}`, { headers: headers(directory) })
  const value = await json(response)
  if (!Array.isArray(value) || !value.every(record)) throw new Error("message response was not a list")
  return value
}

function settled(list: Message[]) {
  const last = list.at(-1)
  const rawInfo = last?.info
  const info = record(rawInfo) ? rawInfo : undefined
  const rawTime = info?.time
  const time = record(rawTime) ? rawTime : undefined
  return (
    !!info &&
    info.role === "assistant" &&
    time?.completed != null &&
    info.error == null &&
    info.finish != null &&
    info.finish !== "tool-calls"
  )
}

function injected(list: Message[]) {
  const index = list.findLastIndex((message) => {
    const info = record(message.info) ? message.info : undefined
    const parts = Array.isArray(message.parts) ? message.parts.filter(record) : []
    return (
      info?.role === "user" &&
      parts.some((part) => part.type === "text" && typeof part.text === "string" && part.text.startsWith("<task"))
    )
  })
  return index >= 0 && index < list.length - 1 && settled(list)
}

async function waitFor(base: string, directory: string, id: string, done: (list: Message[]) => boolean, after: number) {
  const started = Date.now()
  while (Date.now() - started < 300_000) {
    await Bun.sleep(250)
    const list = await messages(base, directory, id)
    if (list.length > after && done(list)) return list
  }
  throw new Error(`timeout waiting for ${id}`)
}

export function usage(list: Message[], after: number): Usage {
  const parts = list
    .slice(after)
    .flatMap((message) => (Array.isArray(message.parts) ? message.parts.filter(record) : []))
  const finishes = parts.filter((part) => part.type === "step-finish")
  return {
    requests: finishes.length,
    input: finishes.reduce((sum, part) => {
      const tokens = record(part.tokens) ? part.tokens : undefined
      return sum + Number(tokens?.input ?? 0)
    }, 0),
    cacheRead: finishes.reduce((sum, part) => {
      const tokens = record(part.tokens) ? part.tokens : undefined
      const cache = record(tokens?.cache) ? tokens.cache : undefined
      return sum + Number(cache?.read ?? 0)
    }, 0),
  }
}

async function step(
  base: string,
  directory: string,
  id: string,
  model: Model,
  label: string,
  textValue: string,
  done: (list: Message[]) => boolean,
  count: () => number,
  editorContext?: Record<string, unknown>,
) {
  const from = count()
  const before = await messages(base, directory, id)
  const started = new Date().toISOString()
  const query = `directory=${encodeURIComponent(directory)}`
  const response = await request(`${base}/session/${id}/prompt_async?${query}`, {
    method: "POST",
    headers: headers(directory),
    body: JSON.stringify({
      parts: [{ type: "text", text: textValue }],
      agent: "code",
      model,
      ...(editorContext ? { editorContext } : {}),
    }),
  })
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
  const after = await waitFor(base, directory, id, done, before.length)
  return {
    label,
    session: id,
    from: from + 1,
    to: count(),
    at: started,
    usage: usage(after, before.length),
  } satisfies Step
}

async function writeCapture(out: string, records: Record<string, unknown>[]) {
  const req = path.join(out, "req")
  await rm(req, { recursive: true, force: true })
  await mkdir(req, { recursive: true })
  for (const [index, body] of records.entries()) {
    await Bun.write(
      path.join(req, `req-${String(index + 1).padStart(3, "0")}.json`),
      JSON.stringify(publicBody(body), null, 2),
    )
  }
}

function realTable(steps: Step[]) {
  console.log("| Scenario | Requests | Input tokens | Cache read |")
  console.log("|---|---:|---:|---:|")
  for (const step of steps) {
    console.log(
      `| ${step.label} | ${step.usage?.requests ?? 0} | ${step.usage?.input ?? 0} | ${step.usage?.cacheRead ?? 0} |`,
    )
  }
}

async function runBench(label: string, real: Model | undefined) {
  const out = await artifactDir(label)
  await mkdir(out, { recursive: true })
  await artifactDir(label)
  await removeTemp(path.join(out, "req"))
  const tempBase = path.join(tmpdir(), "kilo")
  await mkdir(tempBase, { recursive: true })
  // A fixed path keeps the temporary project path, and so the system text, identical between runs.
  // Concurrent runs are not supported.
  const rootDir = path.join(tempBase, "prompt-cache-bench-run")
  await rm(rootDir, { recursive: true, force: true })
  await mkdir(rootDir, { recursive: true })
  const model = real ?? { providerID: "capture", modelID: "capture-model" }
  let project = ""
  let memoryRoot: string | undefined
  let capture: ReturnType<typeof startCapture> | undefined
  let backend: Awaited<ReturnType<typeof startBackend>> | undefined
  let cleanupError = false
  const steps: Step[] = []
  const sessions = { a: "", b: "", c: "" }
  try {
    project = await syntheticProject(rootDir)
    const data = real
      ? (process.env.XDG_DATA_HOME ?? path.join(homedir(), ".local", "share"))
      : path.join(rootDir, "data")
    memoryRoot = await seedMemory(data, project)
    capture = real ? undefined : startCapture()
    const config = real
      ? undefined
      : JSON.stringify({
          model: "capture/capture-model",
          small_model: "capture/capture-model",
          enabled_providers: ["capture"],
          agent: { general: { model: "capture/capture-model" } },
          provider: {
            capture: {
              name: "Synthetic Capture",
              npm: "@ai-sdk/openai-compatible",
              options: { apiKey: "synthetic", baseURL: capture!.url },
              models: {
                "capture-model": {
                  name: "Capture",
                  tool_call: true,
                  attachment: true,
                  limit: { context: 100000, output: 10000 },
                },
              },
            },
          },
        })
    backend = await startBackend(real ? { ...process.env } : environment(rootDir, config!))
    const base = backend.url
    const count = () => capture?.count ?? 0
    const editor = { shell: "/bin/fish", activeFile: "README.md", openTabs: ["README.md"], visibleFiles: ["README.md"] }
    sessions.a = await createSession(base, project, "Cache bench A")
    steps.push(
      await step(
        base,
        project,
        sessions.a,
        model,
        "A1 first turn",
        "Read README.md and summarize it in one sentence.",
        settled,
        count,
        editor,
      ),
    )
    steps.push(
      await step(
        base,
        project,
        sessions.a,
        model,
        "A2 second turn",
        "Thanks. What is the project name? Answer in a few words.",
        settled,
        count,
        editor,
      ),
    )
    steps.push(
      await step(
        base,
        project,
        sessions.a,
        model,
        "A3 third turn",
        "Reply with the single word: ok.",
        settled,
        count,
        editor,
      ),
    )
    if (!memoryRoot) throw new Error("memory fixture was not initialized")
    await KiloMemory.apply({
      root: memoryRoot,
      ops: [{ action: "add", key: "between_sessions", text: "Synthetic fact added between A and B." }],
    })
    sessions.b = await createSession(base, project, "Cache bench B")
    steps.push(
      await step(
        base,
        project,
        sessions.b,
        model,
        "B1 new session, changed memory",
        "Reply with the single word: ok.",
        settled,
        count,
        editor,
      ),
    )
    sessions.c = await createSession(base, project, "Cache bench C")
    steps.push(
      await step(
        base,
        project,
        sessions.c,
        model,
        "C1 background task, then completion notice",
        "BGTASK: call the task tool once with background=true, subagent_type=general, description='bench background', prompt='Reply with the single word done.'. Do not wait for it; end your turn with one short sentence.",
        injected,
        count,
        editor,
      ),
    )
    steps.push(
      await step(
        base,
        project,
        sessions.c,
        model,
        "C2 user returns after notice",
        "Reply with the single word: ok.",
        settled,
        count,
        editor,
      ),
    )
    const run: RunData = { mode: real ? "real" : "offline", label, model, steps, sessions, complete: true }
    if (capture) {
      await writeCapture(out, capture.records)
      const records = capture.records.map((body, index) => captureBody(body, index + 1))
      const report = analyze(run, records)
      await Bun.write(path.join(out, "run.json"), JSON.stringify(run, null, 2))
      await Bun.write(path.join(out, "report.json"), JSON.stringify(report, null, 2))
      console.log(JSON.stringify(report, null, 2))
      return offlineExit(report)
    }
    await Bun.write(path.join(out, "run.json"), JSON.stringify(run, null, 2))
    const report: Report = {
      mode: "real",
      label,
      complete: true,
      required: steps.map((step) => ({ label: step.label, observed: 1, minimum: 1 })),
      pairs: [],
      cross: { system: true, tools: true },
      memoryChanged: true,
      steps,
      shells: [],
    }
    await Bun.write(path.join(out, "report.json"), JSON.stringify(report, null, 2))
    realTable(steps)
    return 0
  } catch (error) {
    console.error(`prompt-cache bench failed: ${error instanceof Error ? error.message : String(error)}`)
    const tail = backend?.stderr.slice(-20).join("\n")
    if (tail) console.error(`backend stderr (last 20 lines):\n${tail}`)
    const run: RunData = { mode: real ? "real" : "offline", label, model, steps, sessions, complete: false }
    const report: Report = {
      mode: run.mode,
      label,
      complete: false,
      required: [],
      pairs: [],
      cross: { system: false, tools: false },
      memoryChanged: false,
      steps,
      shells: [],
      error: "benchmark failed",
    }
    await Bun.write(path.join(out, "run.json"), JSON.stringify(run, null, 2))
    await Bun.write(path.join(out, "report.json"), JSON.stringify(report, null, 2))
    return 1
  } finally {
    try {
      await stopBackend(backend)
    } catch (error) {
      console.error(`backend cleanup failed: ${error instanceof Error ? error.name : "Error"}`)
      cleanupError = true
    }
    try {
      await capture?.server.stop(true)
    } catch (error) {
      console.error(`capture cleanup failed: ${error instanceof Error ? error.name : "Error"}`)
      cleanupError = true
    }
    if (real && memoryRoot) cleanupError = !(await removeTemp(memoryRoot)) || cleanupError
    cleanupError = !(await removeTemp(rootDir)) || cleanupError
    if (cleanupError) {
      console.error("benchmark cleanup failed")
      process.exitCode = 1
    }
  }
}

function isReport(value: unknown): value is Report {
  if (
    !record(value) ||
    typeof value.label !== "string" ||
    typeof value.complete !== "boolean" ||
    typeof value.memoryChanged !== "boolean" ||
    !Array.isArray(value.required) ||
    !Array.isArray(value.pairs)
  )
    return false
  const cross = value.cross
  return record(cross) && typeof cross.system === "boolean" && typeof cross.tools === "boolean"
}

async function readReport(label: string) {
  const value = await Bun.file(path.join(await artifactDir(label), "report.json")).json()
  if (!isReport(value)) throw new Error(`invalid report: ${label}`)
  return value
}

async function compare(base: string, head: string) {
  const left = await readReport(base)
  const right = await readReport(head)
  console.log("| Pair | Base | Head | Change |")
  console.log("|---|---:|---:|---|")
  const labels = new Set([...left.pairs.map((pair) => pair.label), ...right.pairs.map((pair) => pair.label)])
  let changed = offlineExit(left) !== 0 || offlineExit(right) !== 0
  if (changed) console.log("incomplete or invalid report")
  for (const label of labels) {
    const a = left.pairs.find((pair) => pair.label === label)
    const b = right.pairs.find((pair) => pair.label === label)
    const before = a?.shared_pct ?? 0
    const after = b?.shared_pct ?? 0
    const delta = Math.round((after - before) * 10) / 10
    const regression = b?.sameSession !== false && delta < 0
    if (regression) changed = true
    console.log(`| ${label} | ${before}% | ${after}% | ${delta >= 0 ? "+" : ""}${delta} pp |`)
  }
  if (left.layout?.tools_sha !== right.layout?.tools_sha) {
    changed = true
    console.log(`tools sha changed: ${left.layout?.tools_sha ?? "missing"} -> ${right.layout?.tools_sha ?? "missing"}`)
  }
  if (left.layout?.system_sha !== right.layout?.system_sha) {
    changed = true
    console.log(
      `system text changed: ${left.layout?.system_sha ?? "missing"} -> ${right.layout?.system_sha ?? "missing"}`,
    )
  }
  return changed ? 1 : 0
}

function value(args: string[], name: string) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

async function main(args: string[]) {
  const command = args[0]
  if (command === "run") {
    const label = value(args, "--label")
    if (!label) throw new Error("run requires --label <name>")
    if (!validLabel(label)) throw new Error("--label must be one safe path component")
    const raw = value(args, "--real")
    const real = raw
      ? (() => {
          const [providerID, modelID] = raw.split("/", 2)
          if (!providerID || !modelID) throw new Error("--real requires <provider>/<model>")
          return { providerID, modelID }
        })()
      : undefined
    return runBench(label, real)
  }
  if (command === "compare") {
    const base = value(args, "--base")
    const head = value(args, "--head")
    if (!base || !head) throw new Error("compare requires --base <label> --head <label>")
    return compare(base, head)
  }
  throw new Error("usage: run --label <name> [--real <provider>/<model>] | compare --base <label> --head <label>")
}

if (import.meta.main) {
  const code = await main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  })
  if (code !== 0) process.exitCode = code
}
