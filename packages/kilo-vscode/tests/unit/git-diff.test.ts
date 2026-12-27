import { describe, expect, it, spyOn } from "bun:test"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import {
  GIT_DIFF_FILES,
  captureGitDiff,
  captureGitDiffBase,
  resolveBranchBase,
  writeGitDiff,
} from "../../src/kilo-provider/git-diff"

function git(cwd: string, args: string[]) {
  const result = Bun.spawnSync({ cmd: ["git", ...args], cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode === 0) return Buffer.from(result.stdout)
  throw new Error(Buffer.from(result.stderr).toString("utf8") || Buffer.from(result.stdout).toString("utf8"))
}

function commit(dir: string, message = "init") {
  git(dir, ["-c", "user.name=Kilo", "-c", "user.email=kilo@example.com", "commit", "-m", message])
}

async function repo(run: (dir: string) => Promise<void>, branch = "main") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-git-diff-"))
  try {
    git(dir, ["init", "-b", branch])
    git(dir, ["config", "core.autocrlf", "false"])
    await run(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

describe("writeGitDiff", () => {
  it("writes exactly the staged diff and ignores unstaged changes", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "staged.txt"), "before\n")
      await fs.writeFile(path.join(dir, "unstaged.txt"), "before\n")
      git(dir, ["add", "staged.txt", "unstaged.txt"])
      commit(dir)

      await fs.writeFile(path.join(dir, "staged.txt"), "after\n")
      git(dir, ["add", "staged.txt"])
      await fs.writeFile(path.join(dir, "unstaged.txt"), "dirty\n")

      const result = await writeGitDiff(dir, "staged")
      expect(result).toEqual({ kind: "written", file: GIT_DIFF_FILES.staged })

      const written = await fs.readFile(path.join(dir, GIT_DIFF_FILES.staged))
      expect(Buffer.compare(written, git(dir, ["diff", "--staged"]))).toBe(0)
      const text = written.toString("utf8")
      expect(text).toContain("diff --git a/staged.txt b/staged.txt")
      expect(text).toContain("+after")
      expect(text).not.toContain("unstaged.txt")
    })
  })

  it("writes exactly the tracked unstaged diff and excludes staged and untracked files", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "staged.txt"), "before\n")
      await fs.writeFile(path.join(dir, "unstaged.txt"), "before\n")
      git(dir, ["add", "staged.txt", "unstaged.txt"])
      commit(dir)

      await fs.writeFile(path.join(dir, "staged.txt"), "staged\n")
      git(dir, ["add", "staged.txt"])
      await fs.writeFile(path.join(dir, "unstaged.txt"), "unstaged\n")
      await fs.writeFile(path.join(dir, "untracked.txt"), "untracked\n")

      const result = await writeGitDiff(dir, "unstaged")
      expect(result).toEqual({ kind: "written", file: GIT_DIFF_FILES.unstaged })

      const written = await fs.readFile(path.join(dir, GIT_DIFF_FILES.unstaged))
      expect(Buffer.compare(written, git(dir, ["diff"]))).toBe(0)
      const text = written.toString("utf8")
      expect(text).toContain("diff --git a/unstaged.txt b/unstaged.txt")
      expect(text).toContain("+unstaged")
      expect(text).not.toContain("diff --git a/staged.txt b/staged.txt")
      expect(text).not.toContain("untracked.txt")
    })
  })

  it("writes exactly the diff from HEAD with staged and unstaged modifications", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "staged.txt"), "before\n")
      await fs.writeFile(path.join(dir, "unstaged.txt"), "before\n")
      git(dir, ["add", "."])
      commit(dir)

      await fs.writeFile(path.join(dir, "staged.txt"), "staged\n")
      git(dir, ["add", "staged.txt"])
      await fs.writeFile(path.join(dir, "unstaged.txt"), "unstaged\n")

      const result = await writeGitDiff(dir, "local")
      expect(result).toEqual({ kind: "written", file: GIT_DIFF_FILES.local })

      const written = await fs.readFile(path.join(dir, GIT_DIFF_FILES.local))
      expect(Buffer.compare(written, git(dir, ["diff", "HEAD"]))).toBe(0)
      const text = written.toString("utf8")
      expect(text).toContain("staged.txt")
      expect(text).toContain("unstaged.txt")
      expect(text).toContain("+staged")
      expect(text).toContain("+unstaged")
    })
  })

  it("writes staged content for local changes on an unborn branch", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "new.txt"), "hello\n")
      git(dir, ["add", "new.txt"])

      const result = await writeGitDiff(dir, "local")
      expect(result).toEqual({ kind: "written", file: GIT_DIFF_FILES.local })
      const text = await fs.readFile(path.join(dir, GIT_DIFF_FILES.local), "utf8")
      expect(text).toContain("new file mode")
      expect(text).toContain("+hello")
    })
  })

  it("keeps staged and unstaged halves for local changes on an unborn branch", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "new.txt"), "first\n")
      git(dir, ["add", "new.txt"])
      await fs.writeFile(path.join(dir, "new.txt"), "second\n")

      const result = await writeGitDiff(dir, "local")
      expect(result).toEqual({ kind: "written", file: GIT_DIFF_FILES.local })
      const text = await fs.readFile(path.join(dir, GIT_DIFF_FILES.local), "utf8")
      expect(text).toContain("+first")
      expect(text).toContain("+second")
    })
  })

  it("returns empty for clean staged, unstaged, and local diffs without writing files", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "clean\n")
      git(dir, ["add", "file.txt"])
      commit(dir)

      for (const kind of ["staged", "unstaged", "local"] as const) {
        expect(await writeGitDiff(dir, kind)).toEqual({ kind: "empty" })
        await expect(fs.stat(path.join(dir, GIT_DIFF_FILES[kind]))).rejects.toThrow()
      }
    })
  })

  it("writes only committed branch changes against the local main branch", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "tracked.txt"), "base\n")
      await fs.writeFile(path.join(dir, "staged.txt"), "base\n")
      git(dir, ["add", "tracked.txt"])
      git(dir, ["add", "staged.txt"])
      commit(dir)
      git(dir, ["checkout", "-b", "feature"])

      await fs.writeFile(path.join(dir, "tracked.txt"), "feature\n")
      git(dir, ["add", "tracked.txt"])
      commit(dir, "feature")

      git(dir, ["checkout", "main"])
      await fs.writeFile(path.join(dir, "main-only.txt"), "main\n")
      git(dir, ["add", "main-only.txt"])
      commit(dir, "main")
      git(dir, ["checkout", "feature"])
      await fs.writeFile(path.join(dir, "feature-only.txt"), "feature-two\n")
      git(dir, ["add", "feature-only.txt"])
      commit(dir, "feature-two")

      await fs.writeFile(path.join(dir, "tracked.txt"), "uncommitted\n")
      await fs.writeFile(path.join(dir, "staged.txt"), "staged\n")
      git(dir, ["add", "staged.txt"])
      await fs.writeFile(path.join(dir, "untracked.txt"), "untracked\n")

      const base = git(dir, ["merge-base", "HEAD", "main"]).toString("utf8").trim()
      const expected = git(dir, ["diff", base, "HEAD"])
      const result = await writeGitDiff(dir, "branch")
      expect(result).toEqual({ kind: "written", file: GIT_DIFF_FILES.branch })

      const written = await fs.readFile(path.join(dir, GIT_DIFF_FILES.branch))
      expect(Buffer.compare(written, expected)).toBe(0)
      const text = written.toString("utf8")
      expect(text).toContain("+feature")
      expect(text).toContain("feature-only.txt")
      expect(text).toContain("+feature-two")
      expect(text).not.toContain("main-only.txt")
      expect(text).not.toContain("uncommitted")
      expect(text).not.toContain("staged.txt")
      expect(text).not.toContain("untracked.txt")
    })
  })

  it("uses origin HEAD as the branch base when it is available", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)
      git(dir, ["update-ref", "refs/remotes/origin/trunk", "HEAD"])
      git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"])

      await expect(resolveBranchBase(dir)).resolves.toEqual({ ref: "refs/remotes/origin/trunk", label: "trunk" })
    })
  })

  it("skips an origin HEAD ref that points to a tree", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "base\n")
      git(dir, ["add", "file.txt"])
      commit(dir)
      git(dir, ["checkout", "-b", "feature"])
      await fs.writeFile(path.join(dir, "file.txt"), "feature\n")
      git(dir, ["add", "file.txt"])
      commit(dir, "feature")

      const tree = git(dir, ["rev-parse", "HEAD^{tree}"]).toString("utf8").trim()
      git(dir, ["update-ref", "refs/remotes/origin/broken", tree])
      git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/broken"])
      expect(git(dir, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]).toString("utf8").trim()).toBe(
        "refs/remotes/origin/broken",
      )
      expect(git(dir, ["show-ref", "--verify", "--hash", "refs/remotes/origin/broken"]).toString("utf8").trim()).toBe(
        tree,
      )

      await expect(resolveBranchBase(dir)).resolves.toEqual({ ref: "refs/heads/main", label: "main" })
      await expect(writeGitDiff(dir, "branch")).resolves.toEqual({
        kind: "written",
        file: GIT_DIFF_FILES.branch,
      })
    })
  })

  it("falls back from a dangling origin HEAD to the local main branch", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)
      git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone"])

      await expect(resolveBranchBase(dir)).resolves.toEqual({ ref: "refs/heads/main", label: "main" })
    })
  })

  it("uses the canonical local branch when a main tag shadows it", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "base\n")
      git(dir, ["add", "file.txt"])
      commit(dir)
      git(dir, ["checkout", "-b", "feature"])
      await fs.writeFile(path.join(dir, "file.txt"), "feature\n")
      git(dir, ["add", "file.txt"])
      commit(dir, "feature")
      git(dir, ["tag", "main", "HEAD"])

      await expect(resolveBranchBase(dir)).resolves.toEqual({ ref: "refs/heads/main", label: "main" })
      const result = await writeGitDiff(dir, "branch")
      expect(result).toEqual({ kind: "written", file: GIT_DIFF_FILES.branch })
      expect(await fs.readFile(path.join(dir, GIT_DIFF_FILES.branch), "utf8")).toContain("+feature")
    })
  })

  it("does not accept a main tag when no local main or master branch exists", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)
      git(dir, ["tag", "refs/heads/main", "HEAD"])

      await expect(resolveBranchBase(dir)).resolves.toBeUndefined()
    }, "dev")
  })

  it("falls back to the local master branch", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)

      await expect(resolveBranchBase(dir)).resolves.toEqual({ ref: "refs/heads/master", label: "master" })
    }, "master")
  })

  it("prefers local main when both main and master exist", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)
      git(dir, ["branch", "main"])

      await expect(resolveBranchBase(dir)).resolves.toEqual({ ref: "refs/heads/main", label: "main" })
    }, "master")
  })

  it("rejects branch diffs when no default branch exists", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)

      await expect(resolveBranchBase(dir)).resolves.toBeUndefined()
      await expect(writeGitDiff(dir, "branch")).rejects.toThrow(/default branch/i)
    }, "dev")
  })

  it("rejects branch diffs when the current branch has no merge base", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "main.txt"), "main\n")
      git(dir, ["add", "main.txt"])
      commit(dir)
      git(dir, ["checkout", "--orphan", "feature"])
      await fs.writeFile(path.join(dir, "feature.txt"), "feature\n")
      git(dir, ["add", "."])
      commit(dir, "feature")

      await expect(writeGitDiff(dir, "branch")).rejects.toThrow(/merge base/i)
    })
  })

  it("returns an empty branch diff on the default branch without extra commits", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)

      expect(await writeGitDiff(dir, "branch")).toEqual({ kind: "empty" })
      await expect(fs.stat(path.join(dir, GIT_DIFF_FILES.branch))).rejects.toThrow()
    })
  })

  it("rejects a local diff when HEAD is neither a commit nor an unborn branch", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)
      await fs.writeFile(path.join(dir, ".git", "HEAD"), "0000000000000000000000000000000000000000\n")

      await expect(writeGitDiff(dir, "local")).rejects.toThrow(/could not resolve head/i)
    })
  })

  it("rejects diffs larger than the attachment size cap", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "large.txt"), "base\n")
      git(dir, ["add", "large.txt"])
      commit(dir)
      await fs.writeFile(path.join(dir, "large.txt"), "x\n".repeat(210_000))
      git(dir, ["add", "large.txt"])

      await expect(writeGitDiff(dir, "staged")).rejects.toThrow(/too large/i)
      await expect(fs.stat(path.join(dir, GIT_DIFF_FILES.staged))).rejects.toThrow()
    })
  })

  it("includes new untracked files in local changes without touching the real index", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "tracked.txt"), "before\n")
      git(dir, ["add", "tracked.txt"])
      commit(dir)

      await fs.writeFile(path.join(dir, "tracked.txt"), "after\n")
      await fs.writeFile(path.join(dir, "new.txt"), "fresh\n")
      const before = git(dir, ["status", "--porcelain"]).toString("utf8")

      const result = await writeGitDiff(dir, "local")
      expect(result).toEqual({ kind: "written", file: GIT_DIFF_FILES.local })
      const text = await fs.readFile(path.join(dir, GIT_DIFF_FILES.local), "utf8")
      expect(text).toContain("diff --git a/new.txt b/new.txt")
      expect(text).toContain("+fresh")
      expect(text).toContain("+after")

      const after = git(dir, ["status", "--porcelain"]).toString("utf8")
      const withoutOutput = (value: string) =>
        value
          .split("\n")
          .filter((line) => !line.includes(GIT_DIFF_FILES.local))
          .join("\n")
      expect(withoutOutput(after)).toBe(withoutOutput(before))
    })
  })

  it("writes local changes when the only change is a new untracked file", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)
      await fs.writeFile(path.join(dir, "new.txt"), "fresh\n")

      expect(await writeGitDiff(dir, "local")).toEqual({ kind: "written", file: GIT_DIFF_FILES.local })
      expect(await fs.readFile(path.join(dir, GIT_DIFF_FILES.local), "utf8")).toContain("+fresh")
    })
  })

  it("leaves earlier attachments and gitignored files out of local changes", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, ".gitignore"), "ignored.txt\n")
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", ".gitignore", "file.txt"])
      commit(dir)

      await fs.writeFile(path.join(dir, "ignored.txt"), "secret\n")
      for (const file of Object.values(GIT_DIFF_FILES)) {
        await fs.writeFile(path.join(dir, file), "old attachment\n")
      }
      expect(await writeGitDiff(dir, "local")).toEqual({ kind: "empty" })

      await fs.writeFile(path.join(dir, "file.txt"), "changed\n")
      expect(await writeGitDiff(dir, "local")).toEqual({ kind: "written", file: GIT_DIFF_FILES.local })
      const text = await fs.readFile(path.join(dir, GIT_DIFF_FILES.local), "utf8")
      expect(text).toContain("+changed")
      expect(text).not.toContain("old attachment")
      expect(text).not.toContain("ignored.txt")
    })
  })

  it("includes staged and new files for local changes on an unborn branch", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "staged.txt"), "staged\n")
      git(dir, ["add", "staged.txt"])
      await fs.writeFile(path.join(dir, "new.txt"), "fresh\n")

      expect(await writeGitDiff(dir, "local")).toEqual({ kind: "written", file: GIT_DIFF_FILES.local })
      const text = await fs.readFile(path.join(dir, GIT_DIFF_FILES.local), "utf8")
      expect(text).toContain("+staged")
      expect(text.split("diff --git a/new.txt b/new.txt").length - 1).toBe(1)
      expect(git(dir, ["status", "--porcelain"]).toString("utf8")).toContain("?? new.txt")
    })
  })

  it("writes a new file on an unborn branch that has no index yet", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "new.txt"), "fresh\n")

      expect(await writeGitDiff(dir, "local")).toEqual({ kind: "written", file: GIT_DIFF_FILES.local })
      expect(await fs.readFile(path.join(dir, GIT_DIFF_FILES.local), "utf8")).toContain("+fresh")
    })
  })

  it("includes new files from the repository root and the subdirectory when run from a subdirectory", async () => {
    await repo(async (dir) => {
      await fs.mkdir(path.join(dir, "sub"))
      await fs.writeFile(path.join(dir, "sub", "inner.txt"), "inner\n")
      git(dir, ["add", "sub/inner.txt"])
      commit(dir)
      await fs.writeFile(path.join(dir, "root-new.txt"), "rooted\n")
      await fs.writeFile(path.join(dir, "sub", "inner-new.txt"), "nested\n")

      const result = await writeGitDiff(path.join(dir, "sub"), "local")
      expect(result).toEqual({ kind: "written", file: GIT_DIFF_FILES.local })
      const text = await fs.readFile(path.join(dir, "sub", GIT_DIFF_FILES.local), "utf8")
      expect(text).toContain("diff --git a/root-new.txt b/root-new.txt")
      expect(text).toContain("+rooted")
      expect(text).toContain("diff --git a/sub/inner-new.txt b/sub/inner-new.txt")
      expect(text).toContain("+nested")
    })
  })

  it("includes new files whose names contain spaces and brackets", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)
      await fs.writeFile(path.join(dir, "new [1].ts"), "bracket\n")
      await fs.writeFile(path.join(dir, "my new file.ts"), "spaced\n")

      expect(await writeGitDiff(dir, "local")).toEqual({ kind: "written", file: GIT_DIFF_FILES.local })
      const text = await fs.readFile(path.join(dir, GIT_DIFF_FILES.local), "utf8")
      expect(text).toContain("diff --git a/new [1].ts b/new [1].ts")
      expect(text).toContain("+bracket")
      expect(text).toContain("+spaced")
    })
  })

  it("rejects non-repositories and resolves no branch base", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-git-diff-nogit-"))
    try {
      await expect(writeGitDiff(dir, "staged")).rejects.toThrow(/not a git repository/i)
      await expect(resolveBranchBase(dir)).resolves.toBeUndefined()
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe("captureGitDiff", () => {
  it("posts the written path and empty marker", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "new.txt"), "hello\n")
      git(dir, ["add", "new.txt"])
      const posts: unknown[] = []
      await captureGitDiff({ requestId: "r1", kind: "staged", dir, post: (m) => posts.push(m), error: String })
      expect(posts).toEqual([{ type: "gitDiffResult", requestId: "r1", path: GIT_DIFF_FILES.staged }])
    })
    await repo(async (dir) => {
      const posts: unknown[] = []
      await captureGitDiff({ requestId: "r2", kind: "staged", dir, post: (m) => posts.push(m), error: String })
      expect(posts).toEqual([{ type: "gitDiffResult", requestId: "r2", empty: true }])
    })
  })

  it("posts a user-facing error for a non-repository", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-git-diff-nogit-"))
    const log = spyOn(console, "error").mockImplementation(() => {})
    try {
      const posts: unknown[] = []
      await captureGitDiff({
        requestId: "r3",
        kind: "staged",
        dir,
        post: (m) => posts.push(m),
        error: (e) => (e instanceof Error ? e.message : String(e)),
      })
      expect(posts).toEqual([
        { type: "gitDiffError", requestId: "r3", error: expect.stringMatching(/not a git repository/i) },
      ])
    } finally {
      log.mockRestore()
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe("captureGitDiffBase", () => {
  it("posts the resolved base label", async () => {
    await repo(async (dir) => {
      await fs.writeFile(path.join(dir, "file.txt"), "content\n")
      git(dir, ["add", "file.txt"])
      commit(dir)
      const posts: unknown[] = []

      await captureGitDiffBase({ requestId: "r4", dir, post: (m) => posts.push(m) })

      expect(posts).toEqual([{ type: "gitDiffBaseResult", requestId: "r4", base: "main" }])
    })
  })

  it("posts no base label for a non-repository", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-git-diff-nogit-"))
    try {
      const posts: unknown[] = []

      await captureGitDiffBase({ requestId: "r5", dir, post: (m) => posts.push(m) })

      expect(posts).toEqual([{ type: "gitDiffBaseResult", requestId: "r5" }])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
