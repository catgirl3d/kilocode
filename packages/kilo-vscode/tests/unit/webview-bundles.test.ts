import { describe, it, expect } from "bun:test"
import { build, context } from "esbuild"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const bundles = require("../../script/webview-bundles.js")
const names = ["webview", "agent-manager", "settings"] as const

function write(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

function base(fx: ReturnType<typeof fixture>) {
  return {
    absWorkingDir: fx.dir,
    outdir: fx.dist,
    bundle: true,
    format: "iife",
    minify: false,
    sourcemap: false,
    sourcesContent: false,
    platform: "browser",
    logLevel: "silent",
    loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
  }
}

function fixture(label: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kilo-webview-bundles-${label}-`))
  const src = path.join(dir, "shared")
  const dist = path.join(dir, "dist")
  write(path.join(src, "a.js"), 'import { b } from "./b.js"\nexport const a = "STATIC_A" + b\n')
  write(path.join(src, "b.js"), 'export const b = "STATIC_B"\n')
  write(path.join(src, "lazy-a.js"), 'import { a } from "./a.js"\nexport default "LAZY_A" + a\n')
  write(path.join(src, "lazy-b.js"), 'import { b } from "./b.js"\nexport default "LAZY_B" + b\n')
  write(path.join(src, "entry.css"), "body { color: red; }\n")
  const entries: Record<string, string> = {
    webview: path.join(dir, "webview-ui", "src", "index.tsx"),
    "agent-manager": path.join(dir, "webview-ui", "agent-manager", "index.tsx"),
    settings: path.join(dir, "webview-ui", "settings", "index.tsx"),
  }
  for (const name of names) {
    write(
      entries[name],
      `import "../../shared/entry.css"\n` +
        `import { a } from "../../shared/a.js"\n` +
        `export const loadA = () => import("../../shared/lazy-a.js")\n` +
        `export const loadB = () => import("../../shared/lazy-b.js")\n` +
        `console.log("ENTRY_${name}", a)\n`,
    )
  }
  return { dir, src, dist, entries }
}

function read(file: string) {
  return JSON.parse(fs.readFileSync(file, "utf8"))
}

function expectGraph(fx: ReturnType<typeof fixture>, name: (typeof names)[number]) {
  const preload = read(path.join(fx.dist, `${name}-preload.json`))
  expect(Array.isArray(preload)).toBe(true)
  expect(preload.length).toBeGreaterThan(0)
  expect(new Set(preload).size).toBe(preload.length)
  expect(fs.existsSync(path.join(fx.dist, `${name}.js`))).toBe(true)
  expect(fs.existsSync(path.join(fx.dist, `${name}.css`))).toBe(true)

  const contents: string[] = []
  for (const file of preload) {
    expect(typeof file).toBe("string")
    expect(file.startsWith(`${name}/`)).toBe(true)
    expect(file.endsWith(".js")).toBe(true)
    expect(file.includes("\\")).toBe(false)
    expect(file.startsWith("/")).toBe(false)
    expect(file.includes("..")).toBe(false)
    expect(file).not.toBe(`${name}.js`)
    const full = path.join(fx.dist, file)
    expect(fs.existsSync(full)).toBe(true)
    contents.push(fs.readFileSync(full, "utf8"))
  }

  expect(contents.some((content) => content.includes("STATIC_A"))).toBe(true)
  expect(contents.some((content) => content.includes("STATIC_B"))).toBe(true)
  expect(contents.some((content) => content.includes("LAZY_A"))).toBe(false)
  expect(contents.some((content) => content.includes("LAZY_B"))).toBe(false)
  expect(preload.some((file: string) => file.endsWith(".css"))).toBe(false)

  for (const other of names.filter((item) => item !== name)) {
    expect(preload.some((file: string) => file.startsWith(`${other}/`))).toBe(false)
    const entry = fs.readFileSync(path.join(fx.dist, `${name}.js`), "utf8")
    expect(entry.includes(`${other}/`)).toBe(false)
  }
}

async function waitFor(check: () => boolean, label: string) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`timed out waiting for ${label}`)
}

describe("webview module bundles", () => {
  it("builds three separate static ESM graphs with only their own static JS preloads", async () => {
    const fx = fixture("build")
    const shared = { name: "shared-test-plugin", setup() {} }
    const configs = bundles.configs({ ...base(fx), plugins: [shared] })
    expect(configs).toHaveLength(3)
    for (const config of configs) {
      expect(config.format).toBe("esm")
      expect(config.splitting).toBe(true)
      expect(config.metafile).toBe(true)
      expect(config.plugins[0]).toBe(shared)
    }

    const results = await Promise.all(configs.map((config) => build(config)))
    expect(results).toHaveLength(3)

    for (const name of names) expectGraph(fx, name)
  })

  it("rejects base entryPoints that would rebuild a module entry in the IIFE graph", () => {
    const fx = fixture("conflict")
    expect(() => bundles.configs({ ...base(fx), entryPoints: { webview: "webview-ui/src/index.tsx" } })).toThrow()
    expect(() =>
      bundles.configs({ ...base(fx), entryPoints: { legacy: "webview-ui/agent-manager/index.tsx" } }),
    ).toThrow()
  })

  it("collects transitive static local JS only, terminates cycles, and skips non-JS or foreign edges", () => {
    const dist = path.join(os.tmpdir(), "kilo-webview-bundles-synthetic", "dist")
    const file = (...parts: string[]) => path.join(dist, ...parts)
    const metafile = {
      outputs: {
        [file("webview.js")]: {
          imports: [
            { path: file("webview", "a.js"), kind: "import-statement" },
            { path: file("webview", "a.js"), kind: "import-statement" },
            { path: file("webview", "lazy.js"), kind: "dynamic-import" },
            { path: file("webview.css"), kind: "import-statement" },
            { path: file("settings", "foreign.js"), kind: "import-statement" },
            { path: "https://example.com/lib.js", kind: "import-statement", external: true },
            { path: "node:fs", kind: "import-statement", external: true },
          ],
        },
        [file("webview", "a.js")]: {
          imports: [
            { path: file("webview", "b.js"), kind: "import-statement" },
            { path: file("webview.js"), kind: "import-statement" },
          ],
        },
        [file("webview", "b.js")]: {
          imports: [{ path: file("webview", "a.js"), kind: "import-statement" }],
        },
        [file("webview", "lazy.js")]: {
          imports: [{ path: file("webview", "lazy-dep.js"), kind: "import-statement" }],
        },
        [file("webview", "lazy-dep.js")]: { imports: [] },
        [file("webview.css")]: { imports: [] },
        [file("settings", "foreign.js")]: { imports: [] },
      },
    }

    expect(bundles.collect(metafile, dist, "webview", os.tmpdir())).toEqual(["webview/a.js", "webview/b.js"])
  })

  it("keeps an existing preload list on a failed build and updates it after a successful rebuild", async () => {
    const fx = fixture("failure")
    const configs = bundles.configs(base(fx))
    const settings = configs[2]
    const preloadFile = path.join(fx.dist, "settings-preload.json")
    await build(settings)
    const before = read(preloadFile)
    const raw = fs.readFileSync(preloadFile, "utf8")
    expect(before.length).toBeGreaterThan(0)

    const entry = fx.entries.settings
    const original = fs.readFileSync(entry, "utf8")
    fs.writeFileSync(entry, `${original}\nimport "./does-not-exist.js"\n`)
    let failed = false
    try {
      await build(settings)
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
    expect(fs.readFileSync(preloadFile, "utf8")).toBe(raw)

    fs.writeFileSync(entry, original)
    write(path.join(fx.src, "a.js"), 'import { b } from "./b.js"\nexport const a = "STATIC_A_REBUILT" + b\n')
    await build(settings)
    const updated = read(preloadFile)
    expect(updated).not.toEqual(before)
    for (const file of updated) expect(fs.existsSync(path.join(fx.dist, file))).toBe(true)
    const contents = updated.map((file: string) => fs.readFileSync(path.join(fx.dist, file), "utf8"))
    expect(contents.some((content: string) => content.includes("STATIC_A_REBUILT"))).toBe(true)
  })

  it("builds the same separate graphs in watch mode and does not clean generated directories on rebuild", async () => {
    const fx = fixture("watch")
    const configs = bundles.configs(base(fx))
    const contexts = await Promise.all(configs.map((config) => context(config)))
    try {
      await Promise.all(contexts.map((context: { watch: () => Promise<void> }) => context.watch()))
      await waitFor(
        () =>
          names.every(
            (name) =>
              fs.existsSync(path.join(fx.dist, `${name}-preload.json`)) &&
              fs.existsSync(path.join(fx.dist, `${name}.js`)) &&
              fs.existsSync(path.join(fx.dist, `${name}.css`)),
          ),
        "initial watch build",
      )
      for (const name of names) expectGraph(fx, name)

      const stale = path.join(fx.dist, "settings", "stale-old-chunk.js")
      write(stale, "OLD_CHUNK")
      fs.appendFileSync(fx.entries.settings, '\nconsole.log("WATCH_REBUILD_MARK")\n')
      await waitFor(
        () => fs.readFileSync(path.join(fx.dist, "settings.js"), "utf8").includes("WATCH_REBUILD_MARK"),
        "watch rebuild",
      )
      expect(fs.existsSync(stale)).toBe(true)
      expectGraph(fx, "settings")
    } finally {
      await Promise.all(contexts.map((context: { dispose: () => Promise<void> }) => context.dispose()))
    }
  }, 30_000)

  it("selects only the three dedicated generated directories for cleanup", () => {
    const dist = path.join(os.tmpdir(), "kilo-webview-bundles-clean", "dist")
    expect(bundles.dirs(dist)).toEqual(names.map((name) => path.join(dist, name)))
  })
})
