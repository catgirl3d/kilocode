import { describe, it, expect } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as vscode from "vscode"
import { buildConnectSrc, buildCspString } from "../../src/webview-html-utils"
import { KiloProvider } from "../../src/KiloProvider"
import { VscodeHost } from "../../src/agent-manager/vscode-host"
import { buildWebviewHtml } from "../../src/utils"

function extension(manifests: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kilo-webview-html-"))
  fs.mkdirSync(path.join(root, "dist"), { recursive: true })
  for (const [name, content] of Object.entries(manifests)) {
    const file = path.join(root, "dist", name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  return vscode.Uri.file(root)
}

function webview(name: string) {
  return {
    cspSource: `vscode-resource://${name}`,
    options: {},
    html: "",
    asWebviewUri: (uri: { fsPath: string }) => ({
      toString: () => `webview://${name}${uri.fsPath.replace(/\\/g, "/")}`,
    }),
    postMessage: async () => true,
    onDidReceiveMessage: () => ({ dispose: () => {} }),
    onDidChangeViewState: () => ({ dispose: () => {} }),
  }
}

function connection() {
  const pending = new Promise<void>(() => {})
  return {
    getServerInfo: () => ({ port: 3000 }),
    getConnectionError: () => undefined,
    connect: () => pending,
    onSessionAcknowledged: () => () => {},
    registerVisible: () => {},
    registerAttached: () => {},
    unregisterVisible: () => {},
    unregisterAttached: () => {},
    sandboxPreference: { onChange: () => () => {} },
  }
}

function panel(view: ReturnType<typeof webview>) {
  return {
    title: "",
    active: true,
    visible: true,
    viewColumn: vscode.ViewColumn.One,
    webview: view,
    reveal: () => {},
    dispose: () => {},
    onDidDispose: () => ({ dispose: () => {} }),
    onDidChangeViewState: () => ({ dispose: () => {} }),
  }
}

function provider(root: vscode.Uri, opts: ConstructorParameters<typeof KiloProvider>[3] = {}) {
  return new KiloProvider(root, connection() as never, undefined, opts)
}

function htmlOf(root: vscode.Uri, opts: ConstructorParameters<typeof KiloProvider>[3] = {}, name = "settings") {
  const view = webview(name)
  const target = panel(view)
  const instance = provider(root, opts)
  try {
    instance.resolveWebviewPanel(target as never)
    return view.html
  } finally {
    instance.dispose()
  }
}

function manager(root: vscode.Uri, name: string, mode: "open" | "restore") {
  const host = new VscodeHost(
    root,
    connection() as never,
    {
      globalState: { get: () => undefined, update: async () => {} },
    } as never,
    { onChange: () => () => {} } as never,
  )
  const target = panel(webview(name))
  if (mode === "restore") {
    return { target, ctx: host.wrapExistingPanel(target as never, { onBeforeMessage: async () => null }) }
  }
  const original = vscode.window.createWebviewPanel
  vscode.window.createWebviewPanel = () => target as never
  try {
    return { target, ctx: host.openPanel({ onBeforeMessage: async () => null }) }
  } finally {
    vscode.window.createWebviewPanel = original
  }
}

function href(name: string, root: vscode.Uri, file: string) {
  return `webview://${name}${root.fsPath.replace(/\\/g, "/")}/dist/${file}`
}

function preloadLinks(html: string) {
  return [...html.matchAll(/<link nonce="([^"]+)" rel="modulepreload" href="([^"]+)">/g)].map((match) => ({
    nonce: match[1],
    href: match[2],
  }))
}

function cspOf(html: string) {
  return html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1] ?? ""
}

function scriptOf(html: string) {
  return html.match(/<script nonce="([^"]+)" type="module" src="([^"]+)"><\/script>/)
}

describe("Agent Manager splash preference injection", () => {
  it("injects safe tri-state preferences the webview can read back", () => {
    for (const preference of [undefined, false, true, "</script><script>bad()</script>"]) {
      const expected = typeof preference === "boolean" ? preference : undefined
      const uri = vscode.Uri.file("/extension/resource")
      const html = buildWebviewHtml({ cspSource: "vscode-resource://test" } as never, {
        scriptUri: uri,
        styleUri: uri,
        iconsBaseUri: uri,
        workerUri: uri,
        title: "Agent Manager",
        agentManagerSplash: preference as never,
        introDismissed: true,
        splashFolded: preference as never,
      })
      expect(html).toContain(`window.KILO_AGENT_MANAGER_SPLASH_FOLDED = ${expected};`)
      expect(html).not.toContain("<script>bad()")
      const script = html.match(/<script nonce="[^"]+">(window\.ICONS_BASE_URI[^<]*)<\/script>/)?.[1]
      const scope: Record<string, unknown> = {}
      new Function("window", script!)(scope)
      expect(scope.KILO_AGENT_MANAGER_SPLASH_FOLDED).toBe(expected)
      expect(scope.KILO_AGENT_MANAGER_SPLASH).toBe(preference === true)
      expect(scope.KILO_AGENT_MANAGER_INTRO_DISMISSED).toBe(true)
    }
  })
})

describe("Settings webview entry", () => {
  it("starts the current Settings route directly, including after a reload", () => {
    const root = extension({
      "settings-preload.json": JSON.stringify(["settings/chunk-a.js", "settings/chunk-b.js"]),
    })
    let tab = "indexing"
    const render = () => htmlOf(root, { settingsPanel: () => ({ tab, projectId: "</script><script>bad()</script>" }) })
    const first = render()
    expect(first).toContain("/dist/settings.js")
    expect(first).toContain("/dist/settings.css")
    const script = scriptOf(first)
    expect(script).not.toBeNull()
    expect(cspOf(first)).toContain(`script-src 'nonce-${script![1]}'`)
    expect(preloadLinks(first).map((link) => link.href)).toEqual([
      href("settings", root, "settings/chunk-a.js"),
      href("settings", root, "settings/chunk-b.js"),
    ])
    expect(first).toContain('window.KILO_SETTINGS = {"tab":"indexing"')
    expect(first).toContain('"projectId":"\\u003c/script>')
    expect(first).not.toContain("<script>bad()")
    tab = "display"
    expect(render()).toContain('window.KILO_SETTINGS = {"tab":"display"')
  })

  it("starts ordinary chat as a module with nonce, strict-dynamic and local preloads", () => {
    const root = extension({
      "webview-preload.json": JSON.stringify(["webview/chunk-a.js", "webview/chunk-b.js"]),
    })
    const html = htmlOf(root, {}, "chat")
    expect(html).toContain("/dist/webview.js")
    expect(html).toContain("/dist/webview.css")
    const script = scriptOf(html)
    expect(script).not.toBeNull()
    expect(script![2]).toContain("/dist/webview.js")
    expect(cspOf(html)).toContain(`script-src 'nonce-${script![1]}' 'wasm-unsafe-eval' 'strict-dynamic'`)
    expect(cspOf(html)).not.toContain("script-src https:")
    const links = preloadLinks(html)
    expect(links.map((link) => link.href)).toEqual([
      href("chat", root, "webview/chunk-a.js"),
      href("chat", root, "webview/chunk-b.js"),
    ])
    expect(links.every((link) => link.nonce === script![1])).toBe(true)
  })

  it("keeps non-module screens without module scripts or strict-dynamic", () => {
    const uri = vscode.Uri.file("/extension/resource")
    const result = buildWebviewHtml(webview("plain") as never, {
      scriptUri: uri,
      styleUri: uri,
      iconsBaseUri: uri,
      workerUri: uri,
      title: "Viewer",
    })
    expect(result).not.toContain('type="module"')
    expect(cspOf(result)).not.toContain("'strict-dynamic'")
    expect(cspOf(result)).toContain("script-src 'nonce-")
  })
})

describe("webview preload manifests", () => {
  it("loads sidebar and Open in Tab through the chat entry with their own webviews", () => {
    const root = extension({ "webview-preload.json": JSON.stringify(["webview/chunk.js"]) })
    const sidebar = provider(root)
    const view = {
      visible: true,
      title: "",
      webview: webview("sidebar"),
      show: () => {},
      onDidChangeVisibility: () => ({ dispose: () => {} }),
    }
    try {
      sidebar.resolveWebviewView(view as never, {} as never, {} as never)
      expect(scriptOf(view.webview.html)![2]).toContain("/dist/webview.js")
      expect(preloadLinks(view.webview.html).map((link) => link.href)).toEqual([
        href("sidebar", root, "webview/chunk.js"),
      ])
    } finally {
      sidebar.dispose()
    }
    const html = htmlOf(root, {}, "tab")
    expect(scriptOf(html)![2]).toContain("/dist/webview.js")
    expect(preloadLinks(html).map((link) => link.href)).toEqual([href("tab", root, "webview/chunk.js")])
  })

  it("deduplicates preload paths and keeps only entries inside the matching directory", () => {
    const root = extension({
      "webview-preload.json": JSON.stringify(["webview/a.js", "webview/nested/b.js", "webview/a.js"]),
    })
    const html = htmlOf(root, {}, "chat")
    expect(preloadLinks(html).map((link) => link.href)).toEqual([
      href("chat", root, "webview/a.js"),
      href("chat", root, "webview/nested/b.js"),
    ])
  })

  it.each([
    ["missing manifest", {}],
    ["corrupt JSON", { "webview-preload.json": "{not json" }],
    ["non-array", { "webview-preload.json": JSON.stringify({ files: ["webview/a.js"] }) }],
    ["non-string entry", { "webview-preload.json": JSON.stringify(["webview/a.js", 42]) }],
    ["other directory", { "webview-preload.json": JSON.stringify(["settings/a.js"]) }],
    ["path traversal", { "webview-preload.json": JSON.stringify(["webview/../settings/a.js"]) }],
    ["absolute path", { "webview-preload.json": JSON.stringify(["/webview/a.js"]) }],
    ["backslash path", { "webview-preload.json": JSON.stringify(["webview\\a.js"]) }],
    ["external URL", { "webview-preload.json": JSON.stringify(["https://evil.test/a.js"]) }],
    ["non-JS file", { "webview-preload.json": JSON.stringify(["webview/a.css"]) }],
    ["query string", { "webview-preload.json": JSON.stringify(["webview/a.js?x=1"]) }],
  ])("falls back to no preloads for %s while still starting ESM", (_name, manifest) => {
    const root = extension(manifest)
    const html = htmlOf(root, {}, "chat")
    expect(scriptOf(html)).not.toBeNull()
    expect(cspOf(html)).toContain("'strict-dynamic'")
    expect(preloadLinks(html)).toEqual([])
  })

  it("rejects invalid Settings preload manifests without breaking the panel", () => {
    const root = extension({
      "settings-preload.json": JSON.stringify(["settings/ok.js", "../webview/escape.js"]),
    })
    const html = htmlOf(root, { settingsPanel: () => ({ tab: "indexing" }) })
    expect(scriptOf(html)).not.toBeNull()
    expect(preloadLinks(html)).toEqual([])
  })

  it("restores Agent Manager panels with module HTML and local preloads", () => {
    const root = extension({
      "agent-manager-preload.json": JSON.stringify(["agent-manager/chunk-a.js", "agent-manager/chunk-b.js"]),
    })
    const opened = manager(root, "agent-open", "open")
    const restored = manager(root, "agent-restored", "restore")
    try {
      for (const [name, target] of [
        ["agent-open", opened.target],
        ["agent-restored", restored.target],
      ] as const) {
        const script = scriptOf(target.webview.html)
        expect(script).not.toBeNull()
        expect(script![2]).toContain("/dist/agent-manager.js")
        expect(cspOf(target.webview.html)).toContain(
          `script-src 'nonce-${script![1]}' 'wasm-unsafe-eval' 'strict-dynamic'`,
        )
        expect(preloadLinks(target.webview.html).map((link) => link.href)).toEqual([
          href(name, root, "agent-manager/chunk-a.js"),
          href(name, root, "agent-manager/chunk-b.js"),
        ])
      }
    } finally {
      opened.ctx.dispose()
      restored.ctx.dispose()
    }
  })

  it.each(["missing", "corrupt", "foreign"] as const)(
    "starts restored Agent Manager ESM without preloads for a %s manifest",
    (kind) => {
      const root =
        kind === "missing"
          ? extension({})
          : kind === "corrupt"
            ? extension({ "agent-manager-preload.json": "not json" })
            : extension({ "agent-manager-preload.json": JSON.stringify(["webview/chunk.js"]) })
      const { target, ctx } = manager(root, "agent", "restore")
      try {
        const script = scriptOf(target.webview.html)
        expect(script).not.toBeNull()
        expect(cspOf(target.webview.html)).toContain("'strict-dynamic'")
        expect(preloadLinks(target.webview.html)).toEqual([])
      } finally {
        ctx.dispose()
      }
    },
  )
})

describe("buildConnectSrc", () => {
  it("uses wildcard ports when no port specified", () => {
    const result = buildConnectSrc()
    expect(result).toContain("http://127.0.0.1:*")
    expect(result).toContain("http://localhost:*")
    expect(result).toContain("ws://127.0.0.1:*")
    expect(result).toContain("ws://localhost:*")
  })

  it("restricts to specific port when port provided", () => {
    const result = buildConnectSrc(3000)
    expect(result).toContain("http://127.0.0.1:3000")
    expect(result).toContain("http://localhost:3000")
    expect(result).toContain("ws://127.0.0.1:3000")
    expect(result).toContain("ws://localhost:3000")
  })

  it("does not include wildcard when port is provided", () => {
    const result = buildConnectSrc(3000)
    expect(result).not.toContain(":*")
  })

  it("uses the exact port number", () => {
    expect(buildConnectSrc(54321)).toContain(":54321")
  })
})

describe("buildCspString", () => {
  const cspSource = "vscode-resource://test"
  const nonce = "abc123"

  it("includes default-src 'none'", () => {
    expect(buildCspString(cspSource, nonce)).toContain("default-src 'none'")
  })

  it("includes nonce in script-src", () => {
    const result = buildCspString(cspSource, nonce)
    expect(result).toContain(`'nonce-${nonce}'`)
    expect(result).toContain("'wasm-unsafe-eval'")
  })

  it("allows imports from the trusted Settings module without allowing arbitrary script origins", () => {
    const result = buildCspString(cspSource, nonce, undefined, undefined, true)
    expect(result).toContain(`script-src 'nonce-${nonce}' 'wasm-unsafe-eval' 'strict-dynamic'`)
    expect(result).not.toContain("script-src https:")
    expect(buildCspString(cspSource, nonce)).not.toContain("'strict-dynamic'")
  })

  it("includes cspSource in style-src and font-src", () => {
    const result = buildCspString(cspSource, nonce)
    expect(result).toContain(`style-src 'unsafe-inline' ${cspSource}`)
    expect(result).toContain(`font-src ${cspSource}`)
  })

  it("allows only webview resources for the Shiki worker", () => {
    const result = buildCspString(cspSource, nonce)
    expect(result).toContain(`worker-src ${cspSource}`)
    expect(result).not.toContain(`worker-src ${cspSource} blob:`)
  })

  it("includes cspSource and https: in img-src", () => {
    const result = buildCspString(cspSource, nonce)
    expect(result).toContain("img-src")
    expect(result).toContain(cspSource)
    expect(result).toContain("https:")
    expect(result).toContain("data:")
  })

  it("uses wildcard connect-src when no port provided", () => {
    const result = buildCspString(cspSource, nonce)
    expect(result).toContain("http://127.0.0.1:*")
  })

  it("uses specific port in connect-src when port provided", () => {
    const result = buildCspString(cspSource, nonce, 9000)
    expect(result).toContain("http://127.0.0.1:9000")
    expect(result).not.toContain(":*")
  })

  it("includes cspSource in connect-src for source map loading", () => {
    const result = buildCspString(cspSource, nonce)
    expect(result).toMatch(new RegExp(`connect-src\\s+${cspSource.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
  })

  it("does not allow frames for ordinary webviews", () => {
    expect(buildCspString(cspSource, nonce)).not.toContain("frame-src")
  })

  it("limits Agent Manager browser frames to approved loopback origins", () => {
    const result = buildCspString(cspSource, nonce, undefined, "http://localhost:* http://127.0.0.1:*")
    expect(result).toContain("frame-src http://localhost:* http://127.0.0.1:*")
    expect(result).not.toContain("frame-src *")
    expect(result).not.toContain("frame-src https:")
  })

  it("joins directives with semicolons", () => {
    const result = buildCspString(cspSource, nonce)
    const parts = result.split(";")
    expect(parts.length).toBeGreaterThanOrEqual(5)
  })
})
