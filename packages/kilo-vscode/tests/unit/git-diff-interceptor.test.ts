import { describe, expect, it, spyOn } from "bun:test"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { interceptMessage } from "../../src/kilo-provider/git-changes-request"
import { GIT_DIFF_FILES } from "../../src/kilo-provider/git-diff"

function git(cwd: string, args: string[]) {
  const result = Bun.spawnSync({ cmd: ["git", ...args], cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode === 0) return Buffer.from(result.stdout)
  throw new Error(Buffer.from(result.stderr).toString("utf8") || Buffer.from(result.stdout).toString("utf8"))
}

function commit(dir: string, message = "init") {
  git(dir, ["-c", "user.name=Kilo", "-c", "user.email=kilo@example.com", "commit", "-m", message])
}

async function repo(run: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-git-diff-interceptor-"))
  try {
    git(dir, ["init", "-b", "main"])
    git(dir, ["config", "core.autocrlf", "false"])
    await run(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

describe("git diff message interception", () => {
  it("writes the staged diff in the session directory and answers the webview", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "new.txt"), "hello\n")
      git(dir, ["add", "new.txt"])

      const messages: unknown[] = []
      const dirs: Array<string | undefined> = []
      const result = await interceptMessage(
        { type: "requestGitDiff", requestId: "r1", kind: "staged", sessionID: "s1" },
        {
          workspaceDir: (sessionID) => {
            dirs.push(sessionID)
            return dir
          },
          post: (message) => messages.push(message),
          error: String,
        },
      )

      expect(result).toBeNull()
      expect(dirs).toEqual(["s1"])
      expect(messages).toEqual([{ type: "gitDiffResult", requestId: "r1", path: GIT_DIFF_FILES.staged }])
      expect(await fs.readFile(path.join(dir, GIT_DIFF_FILES.staged), "utf8")).toContain("+hello")
    })
  })

  it("writes a committed branch diff", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "tracked.txt"), "base\n")
      git(dir, ["add", "tracked.txt"])
      git(dir, ["-c", "user.name=Kilo", "-c", "user.email=kilo@example.com", "commit", "-m", "init"])
      git(dir, ["checkout", "-b", "feature"])
      await fs.writeFile(path.join(dir, "tracked.txt"), "feature\n")
      git(dir, ["add", "tracked.txt"])
      git(dir, ["-c", "user.name=Kilo", "-c", "user.email=kilo@example.com", "commit", "-m", "feature"])

      const messages: unknown[] = []
      const result = await interceptMessage(
        { type: "requestGitDiff", requestId: "r2", kind: "branch" },
        {
          workspaceDir: () => dir,
          post: (message) => messages.push(message),
          error: String,
        },
      )

      expect(result).toBeNull()
      expect(messages).toEqual([{ type: "gitDiffResult", requestId: "r2", path: GIT_DIFF_FILES.branch }])
    })
  })

  it("routes all four diff kinds and writes each requested file", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "committed.txt"), "base\n")
      await fs.writeFile(path.join(dir, "staged.txt"), "base\n")
      await fs.writeFile(path.join(dir, "unstaged.txt"), "base\n")
      git(dir, ["add", "."])
      commit(dir)
      git(dir, ["checkout", "-b", "feature"])

      await fs.writeFile(path.join(dir, "committed.txt"), "feature\n")
      git(dir, ["add", "committed.txt"])
      commit(dir, "feature")
      await fs.writeFile(path.join(dir, "staged.txt"), "staged\n")
      git(dir, ["add", "staged.txt"])
      await fs.writeFile(path.join(dir, "unstaged.txt"), "unstaged\n")

      const messages: unknown[] = []
      for (const kind of ["staged", "unstaged", "local", "branch"] as const) {
        const requestId = `all-${kind}`
        const result = await interceptMessage(
          { type: "requestGitDiff", requestId, kind },
          {
            workspaceDir: () => dir,
            post: (message) => messages.push(message),
            error: String,
          },
        )

        expect(result).toBeNull()
        expect(messages.at(-1)).toEqual({ type: "gitDiffResult", requestId, path: GIT_DIFF_FILES[kind] })
        await expect(fs.stat(path.join(dir, GIT_DIFF_FILES[kind]))).resolves.toBeTruthy()
      }
    })
  })

  it("rejects an unknown or missing diff kind without resolving a workspace", async () => {
    for (const kind of ["unknown", undefined]) {
      const messages: unknown[] = []
      const dirs: string[] = []
      const result = await interceptMessage(
        { type: "requestGitDiff", requestId: "r3", ...(kind === undefined ? {} : { kind }) },
        {
          workspaceDir: () => {
            dirs.push("called")
            return "/workspace"
          },
          post: (message) => messages.push(message),
          error: String,
        },
      )

      expect(result).toBeNull()
      expect(dirs).toEqual([])
      expect(messages).toEqual([{ type: "gitDiffError", requestId: "r3", error: "Unknown diff type." }])
    }
  })

  it("answers with the local default branch label", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      git(dir, ["-c", "user.name=Kilo", "-c", "user.email=kilo@example.com", "commit", "-m", "init"])

      const messages: unknown[] = []
      const dirs: Array<string | undefined> = []
      const result = await interceptMessage(
        { type: "requestGitDiffBase", requestId: "r4", sessionID: "s2" },
        {
          workspaceDir: (sessionID) => {
            dirs.push(sessionID)
            return dir
          },
          post: (message) => messages.push(message),
          error: String,
        },
      )

      expect(result).toBeNull()
      expect(dirs).toEqual(["s2"])
      expect(messages).toEqual([{ type: "gitDiffBaseResult", requestId: "r4", base: "main" }])
    })
  })

  it("reports workspace resolution failures without starting a capture", async () => {
    const err = new Error("no workspace")
    const diff: unknown[] = []
    const result = await interceptMessage(
      { type: "requestGitDiff", requestId: "r6", kind: "staged" },
      {
        workspaceDir: () => {
          throw err
        },
        post: (message) => diff.push(message),
        error: (value) => (value instanceof Error ? value.message : String(value)),
      },
    )

    expect(result).toBeNull()
    expect(diff).toEqual([{ type: "gitDiffError", requestId: "r6", error: "no workspace" }])

    const base: unknown[] = []
    const baseResult = await interceptMessage(
      { type: "requestGitDiffBase", requestId: "r7" },
      {
        workspaceDir: () => {
          throw new Error("gone")
        },
        post: (message) => base.push(message),
        error: String,
      },
    )

    expect(baseResult).toBeNull()
    expect(base).toEqual([{ type: "gitDiffBaseResult", requestId: "r7" }])
  })

  it("answers with a user-facing error when git fails", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-git-diff-interceptor-nogit-"))
    const log = spyOn(console, "error").mockImplementation(() => {})
    try {
      const messages: unknown[] = []
      const result = await interceptMessage(
        { type: "requestGitDiff", requestId: "r5", kind: "staged" },
        {
          workspaceDir: () => dir,
          post: (message) => messages.push(message),
          error: (e) => (e instanceof Error ? e.message : String(e)),
        },
      )

      expect(result).toBeNull()
      expect(messages).toEqual([
        { type: "gitDiffError", requestId: "r5", error: expect.stringMatching(/not a git repository/i) },
      ])
    } finally {
      log.mockRestore()
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it("leaves unrelated messages untouched", async () => {
    const message = { type: "requestFileSearch", requestId: "r3", query: "a" }
    const result = await interceptMessage(message, {
      workspaceDir: () => "/workspace",
      post: () => {},
      error: String,
    })
    expect(result).toBe(message)
  })
})
