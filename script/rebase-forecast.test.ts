import { afterAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import * as fs from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const script = join(import.meta.dir, "rebase-forecast.ts")
const repo = mkdtempSync(join(tmpdir(), "rebase-forecast-repo-"))
const scratch = mkdtempSync(join(tmpdir(), "rebase-forecast-out-"))

function git(args: string[]): string {
  const res = Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" })
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`)
  return res.stdout.toString().trim()
}

function run(args: string[]) {
  return Bun.spawnSync([process.execPath, script, ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" })
}

// Twenty numbered lines; `edits` replaces the given 1-based line numbers.
function text(edits: Record<number, string> = {}): string {
  return Array.from({ length: 20 }, (_, i) => edits[i + 1] ?? String(i + 1)).join("\n") + "\n"
}

async function write(file: string, content: string) {
  await fs.writeFile(join(repo, file), content)
}

function commit(message: string) {
  git(["add", "-A"])
  git(["commit", "-q", "-m", message])
}

git(["init", "-q", "-b", "main"])
git(["config", "user.name", "Forecast Test"])
git(["config", "user.email", "forecast@example.invalid"])
git(["config", "commit.gpgsign", "false"])
await write("a.txt", text())
await write("c.txt", "c\n")
await write("d.txt", "d\n")
commit("base")
const base = git(["rev-parse", "HEAD"])

git(["checkout", "-q", "-b", "up"])
await write("a.txt", text({ 3: "up3", 15: "up15" }))
git(["rm", "-q", "c.txt"])
commit("upstream: edit a and delete c")
await write("e.txt", "same\n")
commit("upstream: add e")

git(["checkout", "-q", "main"])
await write("a.txt", text({ 3: "fork3" }))
commit("fork: line 3")
await write("a.txt", text({ 3: "fork3", 15: "fork15" }))
commit("fork: line 15")
await write("d.txt", "d2\n")
commit("fork: d")
await write("c.txt", "c2\n")
commit("fork: c")
await write("e.txt", "same\n")
commit("fork: add e (same patch as upstream)")

const main = git(["rev-parse", "main"])
const head = git(["rev-parse", "HEAD"])
const commits = git(["rev-list", "--reverse", "--no-merges", `${base}..main`]).split("\n")
// 10-char SHA of the fork commit at 0-based position `at`.
const stop = (at: number) => (commits.at(at) ?? "").slice(0, 10)

afterAll(async () => {
  await fs.rm(repo, { recursive: true, force: true })
  await fs.rm(scratch, { recursive: true, force: true })
})

test("test merge lists the conflicting files and the fork commits that touch them", async () => {
  const out = join(scratch, "merge")
  const res = run(["--onto", "up", "--out", out])
  expect(res.exitCode).toBe(0)
  const rows = (await fs.readFile(join(out, "merge.tsv"), "utf8")).trim().split("\n")
  expect(rows).toEqual([
    "path\tkind\tcommits",
    `a.txt\tcontent:2\t#1:${stop(0)} #2:${stop(1)}`,
    `c.txt\tupstream-deleted\t#4:${stop(3)}`,
  ])
})

test("replay predicts each stop and reports the paths that stop more than once", async () => {
  const out = join(scratch, "replay")
  const res = run(["--replay", "--onto", "up", "--out", out])
  expect(res.exitCode).toBe(0)
  const rows = (await fs.readFile(join(out, "summary.tsv"), "utf8"))
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => line.split("\t"))
  expect(rows.map((row) => row.at(2))).toEqual(["conflict", "conflict", "clean", "conflict", "upstream"])
  expect(rows.map((row) => row.at(3))).toEqual([
    "a.txt[content:1]",
    "a.txt[content:1]",
    "",
    "c.txt[upstream-deleted]",
    "",
  ])
  expect(res.stdout.toString()).toContain("a.txt: #1, #2")
})

test("leaves the checkout, the refs and the index untouched", () => {
  expect(git(["status", "--porcelain"])).toBe("")
  expect(git(["rev-parse", "main"])).toBe(main)
  expect(git(["rev-parse", "HEAD"])).toBe(head)
})
