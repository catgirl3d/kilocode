#!/usr/bin/env bun
// kilocode_change - new file - [fork] rebase conflict forecast
/// <reference types="bun" />
/**
 * Forecasts the conflicts of the next rebase of this fork onto upstream. It reads
 * the repository and writes only loose Git objects and files under --out, so HEAD,
 * refs, the index and the working tree never change and it is safe during an
 * in-progress rebase.
 *
 *   bun run script/rebase-forecast.ts [--replay] [--branch <rev>] [--onto <rev>] [--base <rev>] [--out <dir>]
 *
 * Default: one in-memory test merge of the fork's net diff. It lists the
 * conflicting files and the fork commits that touch each one.
 * --replay: replays the fork's commits one by one and predicts each stop and the
 * files that stop more than once. It is slower: from half a minute to a few minutes.
 *
 * Limitations: a net-diff merge can hide stops. Replay resolves every conflict
 * toward the fork so the chain can continue, so later stops can differ from a real
 * rebase. Neither mode detects semantic conflicts in auto-merged code or rerere
 * replays. --replay rejects ranges that contain merge commits.
 */
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

type Opts = { env?: Record<string, string>; stdin?: Uint8Array }
type Entry = { mode: string; oid: string; stage: number; path: string }
type Merge = { clean: boolean; tree: string; entries: Entry[]; messages: string[] }
type Conflict = { path: string; kind: string; base?: Entry; ours?: Entry; theirs?: Entry }
type Row = { n: number; sha: string; status: string; subject: string; conflicts: Conflict[] }
type Stop = { n: number; sha: string }

const NOTE_MERGE =
  "A net-diff merge can hide stops (several commits editing one region, or a change one commit makes and a later one reverts). Run `--replay` for the stop count."
const NOTE_REPLAY =
  "The forecast resolves every conflict toward the fork, so later stops in the same files can differ. It does not detect semantic conflicts in auto-merged code or rerere replays."

const args = process.argv.slice(2)
const options = ["--replay", "--branch", "--onto", "--base", "--out"]

function die(msg: string): never {
  console.error(msg)
  process.exit(2)
}

const stray = args.filter((arg) => arg.startsWith("--") && !options.includes(arg))
if (stray.length > 0) die(`unknown option ${stray[0]}`)

function flag(name: string): string | undefined {
  const at = args.indexOf(name)
  if (at === -1) return undefined
  const value = args.at(at + 1)
  if (value == null || value.startsWith("--")) die(`${name} needs a value`)
  return value
}

const top = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], {
  cwd: process.cwd(),
  stdout: "pipe",
  stderr: "pipe",
})
const root = top.exitCode === 0 ? top.stdout.toString().trim() : die("not inside a git checkout")

function spawn(argv: string[], opts: Opts = {}) {
  return Bun.spawnSync(["git", "-c", "core.quotepath=off", ...argv], {
    cwd: root,
    env: { ...process.env, ...opts.env },
    stdin: opts.stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
}

function bytes(argv: string[], opts: Opts = {}): Buffer {
  const res = spawn(argv, opts)
  if (res.exitCode !== 0) die(`git ${argv.join(" ")} failed:\n${res.stderr.toString()}`)
  return res.stdout
}

function git(argv: string[], opts: Opts = {}): string {
  return bytes(argv, opts).toString().trim()
}

const short = (sha: string) => sha.slice(0, 10)

function title(sha: string): string {
  return git(["log", "-1", "--format=%s", sha])
}

function range(base: string, branch: string): string[] {
  return git(["rev-list", "--reverse", "--no-merges", `${base}..${branch}`])
    .split("\n")
    .filter(Boolean)
}

function parse(line: string): Entry {
  const tab = line.indexOf("\t")
  const fields = line.slice(0, tab).split(" ")
  return {
    mode: fields.at(0) ?? "",
    oid: fields.at(1) ?? "",
    stage: Number(fields.at(2)),
    path: line.slice(tab + 1),
  }
}

// Shared by both modes. Exit 0 is clean (first line is the tree). Exit 1 is a
// conflict: conflicted entries follow the tree line up to the first blank line,
// then the informational messages.
function merge(base: string, ours: string, theirs: string): Merge {
  const res = spawn(["merge-tree", "--write-tree", `--merge-base=${base}`, ours, theirs])
  if (res.exitCode !== 0 && res.exitCode !== 1) die(`merge-tree failed:\n${res.stderr.toString()}`)
  const lines = res.stdout.toString().split("\n")
  const blank = lines.indexOf("", 1)
  const end = blank === -1 ? lines.length : blank
  return {
    clean: res.exitCode === 0,
    tree: (lines.at(0) ?? "").trim(),
    entries: lines.slice(1, end).filter(Boolean).map(parse),
    messages: blank === -1 ? [] : lines.slice(blank + 1).filter(Boolean),
  }
}

function kind(tree: string, path: string, base?: Entry, ours?: Entry, theirs?: Entry): string {
  if (theirs == null) return "fork-deleted"
  if (ours == null) return "upstream-deleted"
  const hunks = git(["cat-file", "blob", `${tree}:${path}`])
    .split("\n")
    .filter((line) => line.startsWith("<<<<<<< ")).length
  return `${base == null ? "add/add" : "content"}:${hunks}`
}

function conflicts(merged: Merge): Conflict[] {
  const paths = [...new Set(merged.entries.map((entry) => entry.path))].sort()
  return paths.map((path) => {
    const at = (stage: number) => merged.entries.find((entry) => entry.path === path && entry.stage === stage)
    const base = at(1)
    const ours = at(2)
    const theirs = at(3)
    return { path, kind: kind(merged.tree, path, base, ours, theirs), base, ours, theirs }
  })
}

function stops(path: string, base: string, branch: string, commits: string[]): Stop[] {
  const shas = git(["log", "--format=%H", "--no-merges", `${base}..${branch}`, "--", path])
    .split("\n")
    .filter(Boolean)
  return shas.map((sha) => ({ n: commits.indexOf(sha) + 1, sha })).sort((a, b) => a.n - b.n)
}

async function preview(base: string, onto: string, branch: string, out: string) {
  const commits = range(base, branch)
  const merged = merge(base, onto, branch)
  const found = conflicts(merged).map((c) => ({ ...c, stops: stops(c.path, base, branch, commits) }))
  const tsv = found.map((c) => `${c.path}\t${c.kind}\t${c.stops.map((s) => `#${s.n}:${short(s.sha)}`).join(" ")}`)
  await Bun.write(join(out, "merge.tsv"), ["path\tkind\tcommits", ...tsv].join("\n") + "\n")
  const report =
    found.length === 0
      ? ["no conflicts"]
      : [
          `tree ${merged.tree} (conflict markers; view a file with: git cat-file -p ${merged.tree}:<path>)`,
          ...found.map(
            (c) =>
              `${c.path} [${c.kind}] — ${c.stops.map((s) => `#${s.n} ${short(s.sha)} ${title(s.sha)}`).join(", ")}`,
          ),
          `${found.length} conflicting paths`,
        ]
  console.log([...report, `output ${out}`, "", NOTE_MERGE].join("\n"))
}

async function blend(ours: Entry, theirs: Entry, base: Entry | undefined, tmp: string): Promise<string> {
  const files = { ours: join(tmp, "ours"), base: join(tmp, "base"), theirs: join(tmp, "theirs") }
  await Bun.write(files.ours, bytes(["cat-file", "blob", ours.oid]))
  await Bun.write(files.base, base == null ? "" : bytes(["cat-file", "blob", base.oid]))
  await Bun.write(files.theirs, bytes(["cat-file", "blob", theirs.oid]))
  const res = spawn(["merge-file", "-p", "--theirs", files.ours, files.base, files.theirs])
  if (res.exitCode !== 0) return theirs.oid
  return git(["hash-object", "-w", "--stdin"], { stdin: res.stdout })
}

// The entry the index should hold for a conflicted path, or undefined to remove it.
async function settle(c: Conflict, tmp: string): Promise<Entry | undefined> {
  const ours = c.ours
  const theirs = c.theirs
  if (theirs == null) return undefined
  if (ours == null) return theirs
  return { ...theirs, oid: await blend(ours, theirs, c.base, tmp) }
}

// Builds the next tree from the marked tree with every conflict resolved toward the fork.
async function fold(list: Conflict[], marked: string, index: string, tmp: string): Promise<string> {
  const env = { GIT_INDEX_FILE: index }
  git(["read-tree", marked], { env })
  for (const c of list) {
    const entry = await settle(c, tmp)
    const argv = entry
      ? ["update-index", "--add", "--cacheinfo", `${entry.mode},${entry.oid},${entry.path}`]
      : ["update-index", "--force-remove", c.path]
    git(argv, { env })
  }
  return git(["write-tree"], { env }) || die("write-tree returned no tree")
}

async function replay(base: string, onto: string, branch: string, out: string) {
  if (git(["rev-list", "--merges", "--count", `${base}..${branch}`]) !== "0") {
    die("the range contains merge commits; --replay supports linear branches only")
  }
  const commits = range(base, branch)
  const cherry = git(["rev-list", "--cherry-mark", "--right-only", "--no-merges", `${onto}...${branch}`])
  const upstream = new Set(
    cherry
      .split("\n")
      .filter((line) => line.startsWith("="))
      .map((line) => line.slice(1)),
  )
  const tmp = join(out, "tmp")
  const index = join(out, "index")
  mkdirSync(tmp, { recursive: true })
  const rows: Row[] = []
  const details: string[] = []
  let cur = git(["rev-parse", `${onto}^{tree}`])
  for (const [i, sha] of commits.entries()) {
    const n = i + 1
    const subject = title(sha)
    process.stderr.write(`${n}/${commits.length}\n`)
    if (upstream.has(sha)) {
      rows.push({ n, sha, status: "upstream", subject, conflicts: [] })
      continue
    }
    const merged = merge(`${sha}^`, cur, sha)
    if (merged.clean) {
      rows.push({ n, sha, status: merged.tree === cur ? "empty" : "clean", subject, conflicts: [] })
      cur = merged.tree
      continue
    }
    const list = conflicts(merged)
    details.push(
      `=== #${n} ${short(sha)} ${subject}`,
      `  tree ${merged.tree}`,
      ...merged.messages.filter((line) => line.startsWith("CONFLICT")).map((line) => `  ${line}`),
      ...list.map((c) => `  FILE ${c.path} ${c.kind}`),
    )
    cur = await fold(list, merged.tree, index, tmp)
    rows.push({ n, sha, status: "conflict", subject, conflicts: list })
  }
  details.push(`final-tree ${cur}`)
  const table = rows.map((r) =>
    [r.n, short(r.sha), r.status, r.conflicts.map((c) => `${c.path}[${c.kind}]`).join(" "), r.subject].join("\t"),
  )
  await Bun.write(join(out, "summary.tsv"), ["n\tcommit\tstatus\tfiles\tsubject", ...table].join("\n") + "\n")
  await Bun.write(join(out, "detail.txt"), details.join("\n") + "\n")

  const count = (status: string) => rows.filter((r) => r.status === status).length
  const stopped = rows.filter((r) => r.status === "conflict")
  const seen = new Map<string, number[]>()
  for (const r of stopped) {
    for (const c of r.conflicts) {
      seen.set(c.path, [...(seen.get(c.path) ?? []), r.n])
    }
  }
  const repeats = [...seen.keys()].sort().filter((path) => (seen.get(path) ?? []).length > 1)
  console.log(
    [
      `clean ${count("clean")}, empty ${count("empty")}, upstream ${count("upstream")}, conflict ${count("conflict")}`,
      `output ${out}`,
      ...stopped.map(
        (r) => `#${r.n} ${short(r.sha)} ${r.subject} — ${r.conflicts.map((c) => `${c.path}[${c.kind}]`).join(" ")}`,
      ),
      "",
      "Paths conflicting in more than one commit (consolidation candidates):",
      ...(repeats.length === 0
        ? ["  none"]
        : repeats.map((path) => `  ${path}: ${(seen.get(path) ?? []).map((n) => `#${n}`).join(", ")}`)),
      "",
      NOTE_REPLAY,
    ].join("\n"),
  )
}

const branch = flag("--branch") ?? "main"
const onto = flag("--onto") ?? "upstream/main"
const base = flag("--base") ?? git(["merge-base", branch, onto])
const out = resolve(flag("--out") ?? mkdtempSync(join(tmpdir(), "rebase-forecast-")))
mkdirSync(out, { recursive: true })
await (args.includes("--replay") ? replay(base, onto, branch, out) : preview(base, onto, branch, out))
