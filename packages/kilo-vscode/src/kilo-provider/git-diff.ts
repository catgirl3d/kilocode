// fork_change - new file
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { GitOps } from "../agent-manager/GitOps"

export type GitDiffKind = "staged" | "unstaged" | "local" | "branch"

export const GIT_DIFF_FILES: Record<GitDiffKind, string> = {
  staged: "staged_diff_output.txt",
  unstaged: "unstaged_diff_output.txt",
  local: "local_diff_output.txt",
  branch: "branch_diff_output.txt",
}

const OWN = new Set<string>(Object.values(GIT_DIFF_FILES))

export type GitDiffWrite = { kind: "written"; file: string } | { kind: "empty" }

const GIT_DIFF_LIMIT = 400_000

type Base = { ref: string; label: string; commit: string }

export function isGitDiffKind(value: string): value is GitDiffKind {
  return value === "staged" || value === "unstaged" || value === "local" || value === "branch"
}

async function diff(git: GitOps, dir: string, args: string[], env?: NodeJS.ProcessEnv): Promise<Buffer> {
  const result = await git.execGitBuffer(args, dir, { env })
  if (result.code !== 0) throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`)
  return result.stdout
}

async function head(git: GitOps, dir: string): Promise<string | undefined> {
  const result = await git.execGit(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], dir)
  if (result.code === 0) return result.stdout.trim()

  const symbolic = await git.execGit(["symbolic-ref", "--quiet", "HEAD"], dir)
  if (symbolic.code === 0) return undefined
  throw new Error("Could not resolve HEAD.")
}

/** Run `read` with a temporary index that also lists untracked files, so Git diffs them and the real index stays untouched. */
async function untracked(
  git: GitOps,
  dir: string,
  read: (env?: NodeJS.ProcessEnv) => Promise<Buffer>,
): Promise<Buffer> {
  const listed = await git.execGit(["ls-files", "--others", "--exclude-standard", "-z", "--", ":/"], dir)
  if (listed.code !== 0) throw new Error(listed.stderr.trim() || "Could not list new files.")
  // A nested repository is listed as a directory, and earlier attachments are not the user's changes.
  const files = listed.stdout
    .split("\0")
    .filter((file) => file && !file.endsWith("/") && !OWN.has(path.posix.basename(file)))
  if (files.length === 0) return read()

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-git-index-"))
  try {
    const index = path.join(tmp, "index")
    const source = await git.execGit(["rev-parse", "--git-path", "index"], dir)
    if (source.code !== 0) throw new Error(source.stderr.trim() || "Could not find the Git index.")
    await fs.copyFile(path.resolve(dir, source.stdout.trim()), index).catch((err: NodeJS.ErrnoException) => {
      // A new repository has no index until the first `git add`.
      if (err.code !== "ENOENT") throw err
    })
    const env = { ...process.env, GIT_INDEX_FILE: index }
    const add = await git.execGit(
      ["--literal-pathspecs", "add", "--intent-to-add", "--pathspec-from-file=-", "--pathspec-file-nul"],
      dir,
      { env, stdin: files.join("\0") },
    )
    if (add.code !== 0) throw new Error(add.stderr.trim() || "Could not read new files.")
    return await read(env)
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}

async function local(git: GitOps, dir: string): Promise<Buffer> {
  const sha = await head(git, dir)
  return untracked(git, dir, async (env) => {
    if (sha != null) return diff(git, dir, ["diff", sha, "--"], env)

    const parts = [await diff(git, dir, ["diff", "--staged"], env), await diff(git, dir, ["diff"], env)].filter(
      (part) => part.length > 0,
    )
    return Buffer.concat(parts.flatMap((part, index) => (index === 0 ? [part] : [Buffer.from("\n"), part])))
  })
}

export async function writeGitDiff(dir: string, kind: GitDiffKind): Promise<GitDiffWrite> {
  const git = new GitOps({ log: () => undefined })
  try {
    const probe = await git.execGitBuffer(["rev-parse", "--is-inside-work-tree"], dir)
    if (probe.code !== 0 || probe.stdout.toString("utf8").trim() !== "true") {
      throw new Error(probe.stderr.trim() || "Not a git repository.")
    }

    const output =
      kind === "staged"
        ? await diff(git, dir, ["diff", "--staged"])
        : kind === "unstaged"
          ? await diff(git, dir, ["diff"])
          : kind === "local"
            ? await local(git, dir)
            : await (async () => {
                const sha = await head(git, dir)
                if (sha == null) throw new Error("Could not resolve HEAD.")
                const base = await target(git, dir)
                if (!base) throw new Error("Could not determine the default branch.")
                const merge = await git.execGit(["merge-base", sha, base.commit], dir)
                if (merge.code !== 0 || !merge.stdout.trim()) {
                  throw new Error(`Could not find a merge base with ${base.label}.`)
                }
                return diff(git, dir, ["diff", merge.stdout.trim(), sha, "--"])
              })()

    if (output.length > GIT_DIFF_LIMIT) throw new Error("Diff is too large to attach.")
    if (output.length === 0) return { kind: "empty" }

    const file = GIT_DIFF_FILES[kind]
    await fs.writeFile(path.join(dir, file), output)
    return { kind: "written", file }
  } finally {
    git.dispose()
  }
}

export async function resolveBranchBase(dir: string): Promise<{ ref: string; label: string } | undefined> {
  const git = new GitOps({ log: () => undefined })
  try {
    const base = await target(git, dir)
    return base ? { ref: base.ref, label: base.label } : undefined
  } catch {
    return undefined
  } finally {
    git.dispose()
  }
}

async function target(git: GitOps, dir: string): Promise<Base | undefined> {
  const remotePrefix = "refs/remotes/origin/"
  const remote = await git.execGit(["symbolic-ref", "--quiet", `${remotePrefix}HEAD`], dir)
  const ref = remote.stdout.trim()
  const candidates: Array<{ ref: string; label: string }> = []
  if (remote.code === 0 && ref.startsWith(remotePrefix) && ref !== `${remotePrefix}HEAD`) {
    candidates.push({ ref, label: ref.slice(remotePrefix.length) })
  }
  candidates.push({ ref: "refs/heads/main", label: "main" }, { ref: "refs/heads/master", label: "master" })

  for (const candidate of candidates) {
    const found = await git.execGit(["show-ref", "--verify", "--hash", candidate.ref], dir)
    if (found.code !== 0) continue
    const sha = found.stdout.trim()
    const commit = await git.execGit(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`], dir)
    if (commit.code === 0 && commit.stdout.trim()) {
      return { ...candidate, commit: commit.stdout.trim() }
    }
  }
  return undefined
}

export async function captureGitDiff(input: {
  requestId: string
  kind: GitDiffKind
  dir: string
  post: (message: unknown) => void
  error: (error: unknown) => string
}): Promise<void> {
  try {
    const result = await writeGitDiff(input.dir, input.kind)
    if (result.kind === "empty") {
      input.post({ type: "gitDiffResult", requestId: input.requestId, empty: true })
      return
    }
    input.post({ type: "gitDiffResult", requestId: input.requestId, path: result.file })
  } catch (error) {
    console.error("[Kilo New] Failed to write git diff:", error)
    input.post({
      type: "gitDiffError",
      requestId: input.requestId,
      error: input.error(error) || "Failed to write git diff",
    })
  }
}

export async function captureGitDiffBase(input: {
  requestId: string
  dir: string
  post: (message: unknown) => void
}): Promise<void> {
  try {
    const base = await resolveBranchBase(input.dir)
    input.post({ type: "gitDiffBaseResult", requestId: input.requestId, ...(base ? { base: base.label } : {}) })
  } catch (error) {
    console.error("[Kilo New] Failed to resolve git diff base:", error)
    input.post({ type: "gitDiffBaseResult", requestId: input.requestId })
  }
}
