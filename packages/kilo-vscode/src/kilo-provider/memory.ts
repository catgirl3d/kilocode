import * as vscode from "vscode"
import { isMemoryOperation, type MemoryOperation as SharedMemoryOperation } from "@kilocode/kilo-memory/commands" // fork_change
import { MemorySchema } from "@kilocode/kilo-memory/schema"
import type { KiloClient, MemoryShowResponse, MemoryStatusResponse, Session } from "@kilocode/sdk/v2/client" // fork_change
import { retry } from "../services/cli-backend/retry"
import { getErrorMessage } from "../kilo-provider-utils"

type MemorySourceFile = MemorySchema.Source
type MemoryApi = KiloClient["memory"]
// fork_change start
type MemoryOperation = SharedMemoryOperation
type MemoryPromptOperation = "remember" | "forget"
// fork_change end
const CACHE_LIMIT = 8
const STORED_LIMIT = 16
const NO_PROJECT = "No active project for memory. Open a file in the target folder to manage its memory."

export type KiloProviderMemoryMessage = {
  operation: MemoryOperation
  sessionID?: string
  mode?: "status" | "on" | "off"
  confirm?: boolean
  text?: string
  query?: string
  key?: string
  file?: MemorySourceFile
  section?: string
}

export type KiloProviderMemoryInput = {
  client(): KiloClient | undefined
  session(): Session | undefined
  /** Project directory for memory operations, or undefined when project scope is disabled. */
  dir(sessionID?: string): string | undefined
  post(message: unknown): void
}

function file(value: unknown): MemorySourceFile | undefined {
  return MemorySchema.source(value)
}

function operation(value: unknown): MemoryOperation | undefined {
  return isMemoryOperation(value) ? value : undefined
}

// fork_change start
function prompt(value: unknown): MemoryPromptOperation | undefined {
  if (value === "remember" || value === "forget") return value
}

// fork_change end
function mode(value: unknown) {
  if (value === "status" || value === "on" || value === "off") return value
  return undefined
}

function memory(client: KiloClient | undefined): MemoryApi | undefined {
  return (client as { memory?: MemoryApi } | undefined)?.memory
}

function count(text: string) {
  return text.split("\n").filter((line) => line.trim().startsWith("- ")).length
}

function stored(text: string) {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const marker = line.indexOf(":: ")
      return marker === -1 ? line : line.slice(marker + 3)
    })
}

function request(input: Record<string, unknown>): { value: KiloProviderMemoryMessage } | { error: string } {
  const op = operation(input.operation)
  if (!op) return { error: "Unknown memory operation" }
  const source = file(input.file)
  if (input.file !== undefined && !source) return { error: "Invalid memory source file" }
  return {
    value: {
      operation: op,
      sessionID: typeof input.sessionID === "string" ? input.sessionID : undefined,
      mode: mode(input.mode),
      confirm: input.confirm === true,
      text: typeof input.text === "string" ? input.text : undefined,
      query: typeof input.query === "string" ? input.query : undefined,
      key: typeof input.key === "string" ? input.key : undefined,
      file: source,
      section: typeof input.section === "string" ? input.section : undefined,
    },
  }
}

export class KiloProviderMemory {
  private readonly cached = new Map<string, unknown>()
  private tail = Promise.resolve()

  constructor(private readonly input: KiloProviderMemoryInput) {}

  private cache(dir: string, msg: unknown) {
    this.cached.delete(dir)
    this.cached.set(dir, msg)
    while (this.cached.size > CACHE_LIMIT) {
      const key = this.cached.keys().next().value
      if (typeof key !== "string") return
      this.cached.delete(key)
    }
  }

  private serial<T>(fn: () => Promise<T>) {
    // this.tail is always reassigned below to a never-rejecting promise, so it
    // never settles rejected — a single fulfillment handler is sufficient.
    const next = this.tail.then(fn)
    this.tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  async handle(message: Record<string, unknown>): Promise<boolean> {
    if (message.type === "requestMemory") {
      this.fetch(typeof message.sessionID === "string" ? message.sessionID : undefined).catch((err: unknown) =>
        console.error("[Kilo New] fetchAndSendMemory failed:", err),
      )
      return true
    }
    // fork_change start - load persisted memory captures
    if (message.type === "requestMemoryCaptures") {
      await this.requestMemoryCaptures(typeof message.sessionID === "string" ? message.sessionID : undefined)
      return true
    }
    // fork_change end
    if (message.type === "memoryShow") {
      // fork_change start
      const mode = message.mode === "status" || message.mode === "show" ? message.mode : undefined
      await this.show(typeof message.sessionID === "string" ? message.sessionID : undefined, mode)
      // fork_change end
      return true
    }
    if (message.type === "memoryOperation") {
      const parsed = request(message)
      if ("error" in parsed) {
        this.input.post({
          type: "memoryOperationResult",
          operation: typeof message.operation === "string" ? message.operation : "unknown",
          sessionID: typeof message.sessionID === "string" ? message.sessionID : undefined,
          ok: false,
          error: parsed.error,
        })
        return true
      }
      await this.run(parsed.value)
      return true
    }
    // fork_change start
    if (message.type === "memoryPrompt") {
      const op = prompt(message.operation)
      if (!op) return true
      await this.prompt(op, typeof message.sessionID === "string" ? message.sessionID : undefined)
      return true
    }
    // fork_change end
    return false
  }

  fetch(sessionID?: string): Promise<void> {
    return this.serial(() => this.load(sessionID))
  }

  // fork_change start - load persisted memory captures
  async requestMemoryCaptures(sessionID?: string): Promise<void> {
    try {
      const directory = this.input.dir(sessionID ?? this.input.session()?.id)
      const client = this.input.client()
      const api = memory(client)
      if (!sessionID || !client || !api || !directory) {
        console.error("[Kilo New] Cannot load memory captures: missing session, directory, client, or API")
        this.input.post({ type: "memoryCapturesLoaded", sessionID, outcomes: [] })
        return
      }

      const { data } = await api.captures({ sessionID, directory }, { throwOnError: true })
      this.input.post({ type: "memoryCapturesLoaded", sessionID, outcomes: data.outcomes })
    } catch (err) {
      console.error("[Kilo New] Failed to load memory captures:", err)
      this.input.post({ type: "memoryCapturesLoaded", sessionID, outcomes: [] })
    }
  }
  // fork_change end

  /** Resolves once the serialized operation queue has drained. */
  idle(): Promise<void> {
    return this.tail
  }

  private async load(sessionID?: string): Promise<void> {
    try {
      const directory = this.input.dir(sessionID ?? this.input.session()?.id)
      const client = this.input.client()
      if (!client) {
        const cached = directory ? this.cached.get(directory) : undefined
        if (cached && typeof cached === "object" && !Array.isArray(cached)) this.input.post({ ...cached, sessionID })
        else this.input.post({ type: "memoryLoaded", sessionID, error: "Not connected to CLI backend" })
        return
      }

      const api = memory(client)
      if (!api) {
        this.input.post({ type: "memoryLoaded", sessionID, error: "Memory unavailable in CLI backend" })
        return
      }

      if (!directory) {
        this.input.post({ type: "memoryLoaded", sessionID, error: NO_PROJECT })
        return
      }

      const { data: status } = await retry(() => api.status({ directory }, { throwOnError: true }))
      const msg = {
        type: "memoryLoaded",
        sessionID,
        status,
      }
      this.cache(directory, msg)
      this.input.post(msg)
    } catch (err) {
      console.error("[Kilo New] KiloProvider: Failed to fetch memory:", err)
      this.input.post({
        type: "memoryLoaded",
        sessionID,
        error: getErrorMessage(err) || "Failed to load memory",
      })
    }
  }

  // fork_change start
  show(sessionID?: string, mode?: "status" | "show"): Promise<void> {
    // fork_change end
    return this.serial(() => this.doShow(sessionID, mode))
  }

  // fork_change start
  async prompt(value: MemoryPromptOperation, sessionID?: string): Promise<void> {
    const title = value === "remember" ? "Remember in project memory" : "Forget project memory"
    const placeHolder = value === "remember" ? "Project fact, command, or correction" : "Text to remove"
    const text = await vscode.window.showInputBox({ title, placeHolder, ignoreFocusOut: true })
    if (!text?.trim()) {
      this.input.post({ type: "memoryOperationResult", operation: value, sessionID, ok: true })
      return
    }
    await this.run({
      operation: value,
      sessionID,
      ...(value === "remember" ? { text: text.trim() } : { query: text.trim() }),
    })
  }

  private async doShow(sessionID?: string, mode?: "status" | "show"): Promise<void> {
    // fork_change end
    const client = this.input.client()
    if (!client) {
      this.input.post({
        type: "memoryLoaded",
        sessionID,
        error: "Not connected to CLI backend",
      })
      return
    }

    const api = memory(client)

    if (!api) {
      this.input.post({
        type: "memoryLoaded",
        sessionID,
        error: "Memory unavailable in CLI backend",
      })
      return
    }

    try {
      const directory = this.input.dir(sessionID ?? this.input.session()?.id)
      if (!directory) {
        this.input.post({ type: "memoryLoaded", sessionID, error: NO_PROJECT })
        return
      }
      // fork_change start
      const { data: show } = await retry(() => api.show({ directory }, { throwOnError: true }))
      const { data: status } = await retry(() => api.status({ directory }, { throwOnError: true }))
      // fork_change end
      const msg = {
        type: "memoryLoaded",
        sessionID,
        status,
      }
      this.cache(directory, msg)
      this.input.post(msg)
      // fork_change start
      if (mode) {
        this.picker(show, status, mode)
        return
      }
      const current = sessionID ?? this.input.session()?.id
      const startup =
        current && status.state.stats.lastInjectedSessionID === current ? status.state.stats.lastInjectedTokens : 0
      const content = [
        "# Kilo Memory",
        "",
        `Root: ${show.root}`,
        `Enabled: ${show.state.enabled ? "yes" : "no"}`,
        `Auto-save: ${show.state.autoConsolidate ? "on" : "off"}`,
        `Startup context: ${show.state.autoInject ? "on" : "off"}`,
        `Stored index tokens: ${status.index.estimatedTokens}`,
        `Startup context tokens for this session: ${startup}`,
        `Last auto-save model usage: ${status.state.stats.lastConsolidationTokens} tokens`,
        "",
        "## project.md",
        show.sources.project.trim(),
        "",
        "## environment.md",
        show.sources.environment.trim(),
        "",
        "## corrections.md",
        show.sources.corrections.trim(),
        "",
        "## index.kmem",
        show.index.trim(),
        "",
        "## items",
        show.items.trim(),
        "",
        "## changes",
        show.changes.trim(),
        "",
        "## decisions.jsonl",
        show.decisions.trim(),
        "",
      ].join("\n")
      await vscode.workspace
        .openTextDocument({ content, language: "markdown" })
        .then((doc) => vscode.window.showTextDocument(doc, { preview: true }))
      // fork_change end
    } catch (err) {
      console.error("[Kilo New] KiloProvider: Failed to show memory:", err)
      this.input.post({
        type: "memoryLoaded",
        sessionID,
        error: getErrorMessage(err) || "Failed to show memory",
      })
    }
  }

  // fork_change start
  private picker(show: MemoryShowResponse, status: MemoryStatusResponse, mode: "status" | "show") {
    const items = stored(show.items)
    if (mode === "show" && items.length === 0) {
      void vscode.window.showInformationMessage(
        "This project doesn't have any memory yet. It will start showing after you use Kilo.",
      )
      return
    }
    const entries: vscode.QuickPickItem[] = [
      {
        label: `${status.state.enabled ? "Enabled" : "Disabled"} · ${status.state.scope}`,
        description: status.state.autoConsolidate ? "Auto-save on" : "Auto-save off",
      },
      { label: "Storage", detail: status.root },
      {
        label: "Sources",
        description: `project.md ${count(show.sources.project)} · environment.md ${count(show.sources.environment)} · corrections.md ${count(show.sources.corrections)}`,
      },
      {
        label: "Index",
        description: `${status.index.estimatedTokens.toLocaleString()} estimated tokens`,
      },
    ]
    if (mode === "show") {
      const shown = items.slice(0, STORED_LIMIT)
      entries.push(
        {
          label: "Stored memory",
          description:
            shown.length < items.length ? `${shown.length} of ${items.length} shown` : `${shown.length} shown`,
        },
        ...shown.map((label) => ({ label })),
      )
    }
    void vscode.window.showQuickPick(entries, {
      title: mode === "show" ? "Memory" : "Memory status",
      placeHolder: mode === "show" ? "Stored project memory" : "Project memory status",
      matchOnDescription: true,
      matchOnDetail: true,
    })
  }
  // fork_change end

  run(message: KiloProviderMemoryMessage): Promise<boolean> {
    return this.serial(() => this.execute(message))
  }

  /**
   * Serialized status read + enable/disable, so two rapid toggles can't both
   * read the same pre-toggle state and apply the same operation twice.
   * Returns the applied operation, or undefined when it failed (the failure is
   * already posted to the webview by execute()).
   */
  toggle(sessionID?: string): Promise<MemoryOperation | undefined> {
    return this.serial(async () => {
      const client = this.input.client()
      if (!client) throw new Error("Not connected to CLI backend")
      const api = memory(client)
      if (!api) throw new Error("Memory unavailable in CLI backend")
      const directory = this.input.dir(sessionID ?? this.input.session()?.id)
      if (!directory) throw new Error(NO_PROJECT)
      const { data: status } = await retry(() => api.status({ directory }, { throwOnError: true }))
      const operation = status.state.enabled ? "disable" : "enable"
      return (await this.execute({ operation, sessionID })) ? operation : undefined
    })
  }

  private async execute(message: KiloProviderMemoryMessage): Promise<boolean> {
    const client = this.input.client()
    if (!client) {
      this.input.post({
        type: "memoryOperationResult",
        operation: message.operation,
        sessionID: message.sessionID,
        ok: false,
        error: "Not connected to CLI backend",
      })
      return false
    }

    const api = memory(client)
    if (!api) {
      this.input.post({
        type: "memoryOperationResult",
        operation: message.operation,
        sessionID: message.sessionID,
        ok: false,
        error: "Memory unavailable in CLI backend",
      })
      return false
    }

    try {
      const directory = this.input.dir(message.sessionID ?? this.input.session()?.id)
      if (!directory) {
        this.input.post({
          type: "memoryOperationResult",
          operation: message.operation,
          sessionID: message.sessionID,
          ok: false,
          error: NO_PROJECT,
        })
        return false
      }
      const data = await this.action(api, directory, message)
      const refreshed =
        message.operation === "status"
          ? { data }
          : await retry(() => api.status({ directory }, { throwOnError: true })).catch((err: unknown) => {
              console.warn("[Kilo New] Memory changed but refresh failed:", err)
              return undefined
            })
      const status = refreshed?.data
      const result = {
        type: "memoryOperationResult",
        operation: message.operation,
        sessionID: message.sessionID,
        ok: true,
        ...(status ? { status } : {}),
        result: data,
      }
      this.input.post(result)
      if (status) {
        const loaded = {
          type: "memoryLoaded",
          sessionID: message.sessionID,
          status,
        }
        this.cache(directory, loaded)
        this.input.post(loaded)
      } else {
        // Mutation succeeded but the refresh failed: drop the now-stale cached
        // entry so a later offline read doesn't report pre-mutation state.
        this.cached.delete(directory)
      }
      return true
    } catch (err) {
      console.error("[Kilo New] KiloProvider: Failed memory operation:", err)
      this.input.post({
        type: "memoryOperationResult",
        operation: message.operation,
        sessionID: message.sessionID,
        ok: false,
        error: getErrorMessage(err) || "Memory operation failed",
      })
      return false
    }
  }

  private async action(api: MemoryApi, directory: string, message: KiloProviderMemoryMessage) {
    const op = message.operation
    if (op === "enable") return (await api.enable({ directory }, { throwOnError: true })).data
    if (op === "status") return (await api.status({ directory }, { throwOnError: true })).data
    if (op === "inspect") return this.inspect(api, directory)
    if (op === "disable") return (await api.disable({ directory }, { throwOnError: true })).data
    if (op === "rebuild") return (await api.rebuild({ directory }, { throwOnError: true })).data
    if (op === "purge") return this.purge(api, directory, message)
    if (op === "auto") return this.auto(api, directory, message)
    if (op === "verbose") return this.verbose(api, directory, message) // fork_change
    if (op === "dedupe") return this.dedupe(api, directory, message) // fork_change
    if (op === "remember") return this.remember(api, directory, message)
    if (op === "correct") return this.correct(api, directory, message)
    return this.forget(api, directory, message)
  }

  private async remember(api: MemoryApi, directory: string, message: KiloProviderMemoryMessage) {
    const text = message.text?.trim()
    if (!text) throw new Error("Memory text is required")
    return (
      await api.remember(
        {
          directory,
          text,
          key: message.key,
          file: message.file,
          section: message.section,
          sessionID: message.sessionID,
        },
        { throwOnError: true },
      )
    ).data
  }

  private async correct(api: MemoryApi, directory: string, message: KiloProviderMemoryMessage) {
    const text = message.text?.trim()
    if (!text) throw new Error("Correction text is required")
    return (
      await api.correct(
        {
          directory,
          text,
          key: message.key,
          sessionID: message.sessionID,
        },
        { throwOnError: true },
      )
    ).data
  }

  private async forget(api: MemoryApi, directory: string, message: KiloProviderMemoryMessage) {
    const query = message.query?.trim()
    if (!query) throw new Error("Forget query is required")
    return (await api.forget({ directory, query, sessionID: message.sessionID }, { throwOnError: true })).data
  }

  private async inspect(api: MemoryApi, directory: string) {
    const { data: status } = await retry(() => api.status({ directory }, { throwOnError: true }))
    if (!status.state.enabled) throw new Error("Memory is disabled. Run /memory on first.")
    await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(status.root))
    return status
  }

  private async purge(api: MemoryApi, directory: string, message: KiloProviderMemoryMessage) {
    if (message.confirm !== true) throw new Error("Memory purge requires confirmation")
    return (await api.purge({ directory, confirm: true }, { throwOnError: true })).data
  }

  private async auto(api: MemoryApi, directory: string, message: KiloProviderMemoryMessage) {
    if (message.mode === "status") return (await retry(() => api.status({ directory }, { throwOnError: true }))).data
    if (message.mode === "on" || message.mode === "off") {
      return (await api.configure({ directory, autoConsolidate: message.mode === "on" }, { throwOnError: true })).data
    }
    throw new Error("Auto-save mode is required")
  }
  // fork_change start

  private async verbose(api: MemoryApi, directory: string, message: KiloProviderMemoryMessage) {
    if (message.mode === "on" || message.mode === "off") {
      return (await api.configure({ directory, verbose: message.mode === "on" }, { throwOnError: true })).data
    }
    throw new Error("Verbose mode is required")
  }

  private async dedupe(api: MemoryApi, directory: string, message: KiloProviderMemoryMessage) {
    if (message.mode === "on" || message.mode === "off") {
      return (await api.configure({ directory, dedupe: message.mode === "on" }, { throwOnError: true })).data
    }
    throw new Error("Dedupe mode is required")
  }
  // fork_change end
}
