// fork_change - new file
const fs = require("fs")
const path = require("path")

const bundles = [
  { name: "webview", entry: "webview-ui/src/index.tsx" },
  { name: "agent-manager", entry: "webview-ui/agent-manager/index.tsx" },
  { name: "settings", entry: "webview-ui/settings/index.tsx" },
]

function absolute(file, cwd) {
  return path.normalize(path.isAbsolute(file) ? file : path.resolve(cwd, file))
}

function relative(file, outdir, cwd) {
  const abs = absolute(file, cwd)
  const rel = path.relative(outdir, abs)
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return
  return rel.split(path.sep).join("/")
}

function collect(metafile, outdir, name, cwd = process.cwd()) {
  const dist = absolute(outdir, cwd)
  const outputs = new Map()
  for (const [file, output] of Object.entries(metafile?.outputs ?? {})) {
    outputs.set(absolute(file, cwd), output)
  }
  const entry = path.join(dist, `${name}.js`)
  if (!outputs.has(entry)) return
  const files = new Set([entry])
  for (const file of files) {
    for (const item of outputs.get(file)?.imports ?? []) {
      if (item.kind !== "import-statement" || item.external) continue
      const target = absolute(item.path, cwd)
      if (files.has(target) || !outputs.has(target)) continue
      const rel = relative(target, dist, cwd)
      if (!rel || !rel.startsWith(`${name}/`) || !rel.endsWith(".js")) continue
      files.add(target)
    }
  }
  return [...files]
    .filter((file) => file !== entry)
    .map((file) => relative(file, dist, cwd))
    .sort()
}

function plugin(name, outdir, cwd) {
  return {
    name: `${name}-preload`,
    setup(build) {
      build.onEnd((result) => {
        if (result.errors.length > 0 || !result.metafile) return
        const files = collect(result.metafile, outdir, name, cwd)
        if (!files) return
        fs.writeFileSync(path.join(outdir, `${name}-preload.json`), JSON.stringify(files))
      })
    },
  }
}

function config(base, bundle, cwd) {
  const outdir = absolute(base.outdir ?? "dist", cwd)
  return {
    ...base,
    entryPoints: { [bundle.name]: bundle.entry },
    outdir,
    format: "esm",
    splitting: true,
    entryNames: "[name]",
    chunkNames: `${bundle.name}/[name]-[hash]`,
    metafile: true,
    plugins: [...(base.plugins ?? []), plugin(bundle.name, outdir, cwd)],
  }
}

function conflicts(base, cwd) {
  const entries = base.entryPoints
  if (!entries) return false
  const names = new Set(bundles.map((bundle) => bundle.name))
  const files = new Set(bundles.map((bundle) => absolute(bundle.entry, cwd)))
  const items = Array.isArray(entries) ? entries.map((entry) => [undefined, entry]) : Object.entries(entries)
  return items.some(([name, value]) => {
    const file = Array.isArray(value) ? value[0] : value
    return names.has(name) || (typeof file === "string" && files.has(absolute(file, cwd)))
  })
}

function configs(base) {
  const cwd = base.absWorkingDir ?? process.cwd()
  if (conflicts(base, cwd)) {
    throw new Error("base.entryPoints conflicts with the module webview bundles")
  }
  return bundles.map((bundle) => config(base, bundle, cwd))
}

function dirs(outdir) {
  return bundles.map(({ name }) => path.join(outdir, name))
}

function clean(outdir) {
  for (const dir of dirs(outdir)) fs.rmSync(dir, { recursive: true, force: true })
}

module.exports = { configs, collect, clean, dirs }
