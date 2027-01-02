import { describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import * as path from "node:path"
import {
  AudioHooks,
  type CommandKind,
  SoundTriggers,
  classify,
  isCommandTrigger,
  outcome,
  plan,
  resolveSoundFile,
  sourceAllowed,
  taskCommand,
  taskMatch,
  triggerFor,
} from "../../src/services/attention/audio-hooks"
import { readVoicePack } from "../../src/services/attention/voice-pack"
import { defaults } from "../../src/services/attention/command-rules"
import { SoundMapSilent } from "../../src/shared/sound-map"

function result(command: string, code: number) {
  const match = classify(command, defaults)
  return match ? outcome(match, code) : undefined
}

describe("command classification", () => {
  it.each([
    "bun test",
    "npm test",
    "pnpm run test:unit",
    "npm run test-unit",
    "bun run tests",
    "bun run test-data",
    "bun --cwd packages/web run test",
    "pnpm --filter web test",
    "pnpm -w test",
    "pnpm -F web test",
    "npm -w pkg test",
    "npm --workspace pkg test",
    "yarn workspace web test",
    "yarn workspace web run test",
    "pnpm dlx vitest",
    "npx vitest",
    "pnpm exec jest",
    "pnpm exec -- jest",
    "yarn exec -- vitest",
    "pnpm dlx -- vitest",
    "yarn dlx -- jest",
    "pytest",
    "cargo test",
    "make test",
    "make test-unit",
    "make tests",
    "make CI=1 test",
    "make -p test",
    "make -C dir test",
  ])("recognises the test runner %s", (command) => expect(classify(command, defaults)?.kind).toBe("test"))

  it.each([
    "bun run typecheck",
    "npm run type-check",
    "bun typecheck",
    "pnpm typecheck",
    "npx -p typescript tsc",
    "npx tsc --noEmit",
    "npm exec -- tsc --noEmit",
    "npm exec --package typescript -- tsc --noEmit",
    "npm exec -y -- tsc --noEmit",
    "npm exec tsc --noEmit",
    "npm exec tsc -- --noEmit",
    "tsc7",
    "tsgo",
    "vue-tsc",
    "mypy .",
    "pyright",
  ])("recognises the typechecker %s", (command) => expect(classify(command, defaults)?.kind).toBe("typecheck"))

  it.each([
    "bun run build",
    "bun run compile",
    "bun run build:check",
    "bun run build-extension",
    "bun run build_extension",
    "npm run package",
    "pnpm build",
    "yarn build",
    "pnpm --filter web build",
    "pnpm -w build",
    "pnpm -F web build",
    "yarn workspace web build",
    "vite build",
    "next build",
    "webpack",
    "go build ./...",
    "make",
    "make all",
    "make build",
    "make build-extension",
  ])("recognises the build %s", (command) => expect(classify(command, defaults)?.kind).toBe("build"))

  it("does not classify a script whose name only starts with build", () => {
    expect(classify("bun run builder", defaults)).toBeUndefined()
  })

  it.each([
    ["mvn clean install", "build"],
    ["mvn clean test", "test"],
    ["mvn -q test", "test"],
    ["mvn -T 4 clean install", "build"],
    ["mvn test", "test"],
    ["mvn package test", "test"],
    ["mvn clean constructor install", "build"],
    ["./mvnw test", "test"],
    ["mvnw clean install", "build"],
    ["./mvnw.cmd test", "test"],
    ["mvn clean verify", "build"],
    ["mvn compile", "build"],
  ])("recognises the highest-priority Maven goal in %s", (command, kind) =>
    expect(classify(command, defaults)?.kind).toBe(kind),
  )

  it("ignores clean when it is the only Maven goal", () => {
    expect(classify("mvn clean", defaults)).toBeUndefined()
  })

  it.each([
    ["./gradlew clean build", "build"],
    ["./gradlew clean test", "test"],
    ["./gradlew --no-daemon build", "build"],
    ["./gradlew :app:test", "test"],
    ["gradle check", "test"],
    ["gradle :app:assemble", "build"],
    ["gradle --project-dir app build", "build"],
    ["./gradlew build -x test", "build"],
    ["./gradlew build --exclude-task test", "build"],
    ["gradle clean", undefined],
  ])("recognises the highest-priority Gradle task in %s", (command, kind) =>
    expect(classify(command, defaults)?.kind).toBe(kind),
  )

  it.each(["make clean", "make lint", "make help"])("does not classify the unrelated Make target %s", (command) => {
    expect(classify(command, defaults)).toBeUndefined()
  })

  it("recognises the standard Make check target as a test", () => {
    expect(classify("make check", defaults)?.kind).toBe("test")
  })

  it.each([
    ["make build test-unit", "test"],
    ["make -j 2 test", "test"],
    ["make -j2 test", "test"],
    ["make -j test", "test"],
  ])("classifies Make targets and arguments correctly in %s", (command, kind) => {
    expect(classify(command, defaults)?.kind).toBe(kind)
  })

  it.each([
    "bun run deploy",
    "bun run deploy:prod",
    "wrangler deploy",
    "vercel --prod",
    "kubectl apply -f app.yaml",
    "helm upgrade app chart",
  ])("recognises the deploy %s", (command) => expect(classify(command, defaults)?.kind).toBe("deploy"))

  it("does not classify a script whose name only starts with deploy", () => {
    expect(classify("bun run deployment-notes", defaults)).toBeUndefined()
  })

  it.each([
    ["vercel --cwd apps/web env pull", undefined],
    ["vercel --cwd apps/web --prod", "deploy"],
    ["vercel --cwd apps/web deploy", "deploy"],
    ["vercel --token [redacted] deploy", "deploy"],
    ["vercel --prod -e FOO=bar", "deploy"],
    ["vercel dev", undefined],
    ["vercel", "deploy"],
  ])("classifies the Vercel subcommand in %s", (command, kind) => expect(classify(command, defaults)?.kind).toBe(kind))

  it.each([
    "vercel --version",
    "wrangler deploy --dry-run",
    "kubectl apply --dry-run=client -f app.yaml",
    "make --help",
    "npm --version",
    "git commit --dry-run",
  ])("does not classify a command stopped by a common flag: %s", (command) => {
    expect(classify(command, defaults)).toBeUndefined()
  })

  it("recognises a real commit but not a dry run or an unrelated git command", () => {
    expect(classify("git commit -m 'test'", defaults)?.kind).toBe("commit")
    expect(classify("git -C ../repo commit -m x", defaults)?.kind).toBe("commit")
    expect(classify("git -p commit -m x", defaults)?.kind).toBe("commit")
    expect(classify("git -c core.pager=cat commit -m x", defaults)?.kind).toBe("commit")
    expect(classify("git commit --dry-run", defaults)).toBeUndefined()
    expect(classify("git -C ../repo commit --dry-run", defaults)).toBeUndefined()
    expect(classify("git merge main", defaults)).toBeUndefined()
  })

  it("ignores commands that merely mention a trigger", () => {
    expect(classify("grep -r test .", defaults)).toBeUndefined()
    expect(classify("cat foo.test.ts", defaults)).toBeUndefined()
    expect(classify('echo "bun test"', defaults)).toBeUndefined()
  })

  it("recognises gh pr create but not other PR commands", () => {
    expect(classify("gh pr create --title 'x' --body 'y'", defaults)?.kind).toBe("pr")
    expect(classify(`gh pr create --title "x" --body "$(cat <<'EOF'\nbody\nEOF\n)"`, defaults)?.kind).toBe("pr")
    expect(classify("gh pr view 42", defaults)).toBeUndefined()
    expect(classify("gh pr merge 42", defaults)).toBeUndefined()
    expect(classify("gh pr create --help", defaults)).toBeUndefined()
    expect(classify('echo "gh pr create"', defaults)).toBeUndefined()
  })

  it("recognises a quoted Windows executable path", () => {
    expect(classify('"C:\\tools\\tsc.cmd" --noEmit', defaults)?.kind).toBe("typecheck")
  })

  it("splits a Windows path before a command separator", () => {
    expect(classify("Set-Location C:\\repo\\; npm test", defaults)?.kind).toBe("test")
    expect(classify("echo foo\\;bar", defaults)).toBeUndefined()
    expect(classify("echo foo\\; npm test", defaults)).toBeUndefined()
    expect(classify('echo "C:\\repo\\; npm test"', defaults)).toBeUndefined()
  })

  it("applies the commit, deploy, test, typecheck, build priority", () => {
    expect(classify("bun run build && bun test && git commit -m x", defaults)?.kind).toBe("commit")
    expect(classify("bun run typecheck && bun test", defaults)?.kind).toBe("test")
    expect(classify("bun run build && wrangler deploy", defaults)?.kind).toBe("deploy")
    expect(classify("git commit -m x && gh pr create --fill", defaults)?.kind).toBe("pr")
  })
})

describe("command rules", () => {
  it("lets a later rule silence a built-in match", () => {
    const rules = [...defaults, { pattern: "npm test *", action: "none" as const }]
    expect(classify("npm test", rules)).toBeUndefined()
  })

  it("classifies a command from a user rule", () => {
    const rules = [...defaults, { pattern: "just test *", action: "test" as const }]
    expect(classify("just test", rules)?.kind).toBe("test")
  })

  it("treats a user setup command as neutral before &&", () => {
    const rules = [...defaults, { pattern: "mise use *", action: "setup" as const }]
    const match = classify("mise use node@20 && npm test", rules)
    expect(match?.exit).toBe("exact")
    expect(match && outcome(match, 1)).toBe("failure")
  })

  it("refuses the task fallback when any part is explicitly silent", () => {
    expect(taskMatch("npm test --help", "test", "Run tests", defaults)).toBeUndefined()
  })
})

describe("exit attribution", () => {
  it("attributes an exact exit to the last command", () => {
    expect(result("bun test", 0)).toBe("success")
    expect(result("bun test", 1)).toBe("failure")
  })

  it("stays silent for pipelines, alternatives, and command lists after the selected command", () => {
    expect(result("bun test 2>&1 | tail -40", 0)).toBeUndefined()
    expect(result("bun test || true", 0)).toBeUndefined()
    expect(result("bun test; echo $?", 0)).toBeUndefined()
    expect(result("bun test &", 0)).toBeUndefined()
    expect(result("bun test; bun run lint", 0)).toBeUndefined()
  })

  it("attributes a trailing statement terminator to the selected command", () => {
    expect(result("bun test;", 0)).toBe("success")
    expect(result("bun test;", 1)).toBe("failure")
    expect(result("bun test\n", 1)).toBe("failure")
  })

  it("reports success only when a following && segment makes a failure ambiguous", () => {
    expect(result("bun test && echo ok", 0)).toBe("success")
    expect(result("bun test && echo ok", 1)).toBeUndefined()
  })

  it("reports success only when another trigger precedes the selected command in the same && chain", () => {
    expect(result("bun run typecheck && bun test", 0)).toBe("success")
    expect(result("bun run typecheck && bun test", 1)).toBeUndefined()
  })

  it("attributes a failure after an unrelated && prefix", () => {
    expect(result("cd x && bun test", 0)).toBe("success")
    expect(result("cd x && bun test", 1)).toBe("failure")
  })

  it.each([
    ["npm install && npm test", 1, undefined],
    ["npm install && npm test", 0, "success"],
    ["npm run lint && npm test", 1, undefined],
    ["git commit --dry-run && npm test", 1, undefined],
    ["bun install && bun test", 1, undefined],
    ["Set-Location C:\\repo && bun test", 1, "failure"],
    ["pushd /tmp && bun test", 1, "failure"],
    ["export CI=1 && bun test", 1, "failure"],
    ["source .venv/bin/activate && npm test", 1, "failure"],
    [". .venv/bin/activate && npm test", 1, "failure"],
    ["nvm use 20 && npm test", 1, "failure"],
    ["conda activate app && npm test", 1, "failure"],
  ])("attributes && prefixes correctly for %s", (command, code, expected) => {
    expect(result(command, code)).toBe(expected)
  })

  it("attributes the pipeline exit to the selected last command", () => {
    expect(result("false | bun test", 0)).toBe("success")
    expect(result("false | bun test", 1)).toBe("failure")
  })

  it("maps outcomes to event triggers, omitting deploy, commit, and PR failures", () => {
    expect(triggerFor("test", "success")).toBe("testSuccess")
    expect(triggerFor("test", "failure")).toBe("testFailure")
    expect(triggerFor("typecheck", "failure")).toBe("typecheckFailure")
    expect(triggerFor("build", "success")).toBe("buildSuccess")
    expect(triggerFor("deploy", "success")).toBe("deployComplete")
    expect(triggerFor("deploy", "failure")).toBeUndefined()
    expect(triggerFor("commit", "success")).toBe("commit")
    expect(triggerFor("commit", "failure")).toBeUndefined()
    expect(triggerFor("pr", "success")).toBe("prCreated")
    expect(triggerFor("pr", "failure")).toBeUndefined()
  })
})

describe("task commands", () => {
  it("extracts text from every execution kind", () => {
    expect(taskCommand({ kind: "shell", commandLine: "bun test" })).toBe("bun test")
    expect(taskCommand({ kind: "shell", command: "bun", args: ["test"] })).toBe("bun test")
    expect(taskCommand({ kind: "shell", command: { value: "bun" }, args: [{ value: "test" }, "x"] })).toBe("bun test x")
    expect(taskCommand({ kind: "process", process: "npm", args: ["test"] })).toBe("npm test")
    expect(taskCommand({ kind: "npm", script: "build" })).toBe("npm run build")
    expect(taskCommand({ kind: "custom" })).toBeUndefined()
  })

  it("prefers the parsed command over the group and falls back to group then name", () => {
    expect(taskMatch("tsc --noEmit", "build", "Compile", defaults)?.kind).toBe("typecheck")
    expect(taskMatch("unknown", "test", "whatever", defaults)?.kind).toBe("test")
    expect(taskMatch(undefined, "rebuild", "whatever", defaults)?.kind).toBe("build")
    expect(taskMatch(undefined, undefined, "Build extension", defaults)?.kind).toBe("build")
    expect(taskMatch(undefined, undefined, "Run tests", defaults)?.kind).toBe("test")
    expect(taskMatch(undefined, undefined, "Typecheck", defaults)?.kind).toBe("typecheck")
    expect(taskMatch(undefined, undefined, "Deploy site", defaults)?.kind).toBe("deploy")
    expect(taskMatch(undefined, undefined, "Commit changes", defaults)?.kind).toBe("commit")
  })

  it("matches task names by whole words only", () => {
    expect(taskMatch(undefined, undefined, "testimonial", defaults)).toBeUndefined()
    expect(taskMatch(undefined, undefined, "Contest", defaults)).toBeUndefined()
  })

  it("does not fall back to the task name for an explicitly excluded dry run", () => {
    expect(taskMatch("git commit --dry-run", undefined, "git commit --dry-run", defaults)).toBeUndefined()
    expect(taskMatch("git commit --dry-run", undefined, "Commit check", defaults)).toBeUndefined()
    expect(taskMatch("git -C ../repo commit --dry-run", undefined, "Commit check", defaults)).toBeUndefined()
    expect(taskMatch("vercel --version", undefined, "Deploy site", defaults)).toBeUndefined()
    expect(taskMatch("make --help", undefined, "Build", defaults)).toBeUndefined()
    expect(taskMatch("npx --help vitest", undefined, "Run tests", defaults)).toBeUndefined()
    expect(taskMatch("pnpm exec --help jest", undefined, "Run tests", defaults)).toBeUndefined()
    expect(taskMatch("git commit --dry-run && bun test", undefined, "Commit check", defaults)?.kind).toBe("test")
  })

  it("trusts the task exit code when only the group or name identifies the command", () => {
    const match = taskMatch(undefined, "test", "Run tests", defaults)
    expect(match && outcome(match, 1)).toBe("failure")
  })
})

describe("agent part state", () => {
  const running = { id: "p1", type: "tool", tool: "bash", status: "running", command: "bun test", started: true }

  it("plays a completion only for a part this instance saw running", () => {
    const hooks = new AudioHooks(() => defaults)
    expect(hooks.part(running)).toBeUndefined()
    expect(hooks.part({ ...running, status: "completed", exit: 0 })).toBe("testSuccess")
    expect(hooks.part({ ...running, status: "completed", exit: 0 })).toBeUndefined()
  })

  it("stays silent for a completed part after a reset", () => {
    const hooks = new AudioHooks(() => defaults)
    expect(hooks.part(running)).toBeUndefined()
    hooks.reset()
    expect(hooks.part({ ...running, status: "completed", exit: 0 })).toBeUndefined()
  })

  it("stays silent on error, abort, and a missing exit code", () => {
    const hooks = new AudioHooks(() => defaults)
    expect(hooks.part({ ...running, id: "p2", status: "error" })).toBeUndefined()
    expect(hooks.part({ ...running, id: "p3" })).toBeUndefined()
    expect(hooks.part({ ...running, id: "p3", status: "completed", exit: null })).toBeUndefined()
    expect(hooks.part({ ...running, id: "p4", status: "completed" })).toBeUndefined()
  })

  it("plays deploy start only after the process started, once per part", () => {
    const hooks = new AudioHooks(() => defaults)
    const deploy = { ...running, command: "bun run deploy", started: false }
    expect(hooks.part(deploy)).toBeUndefined()
    expect(hooks.part({ ...deploy, started: true })).toBe("deployStart")
    expect(hooks.part({ ...deploy, started: true })).toBeUndefined()
    expect(hooks.part({ ...deploy, status: "completed", exit: 0 })).toBe("deployComplete")
  })

  it("does not play deploy start for a non-deploy command", () => {
    const hooks = new AudioHooks(() => defaults)
    expect(hooks.part({ ...running, command: "bun test" })).toBeUndefined()
  })

  it("plays a PR cue once after a successful gh pr create and stays silent on failure", () => {
    const failed = new AudioHooks(() => defaults)
    const pr = { ...running, command: "gh pr create --fill" }
    expect(failed.part(pr)).toBeUndefined()
    expect(failed.part({ ...pr, status: "completed", exit: 1 })).toBeUndefined()

    const hooks = new AudioHooks(() => defaults)
    expect(hooks.part(pr)).toBeUndefined()
    expect(hooks.part({ ...pr, status: "completed", exit: 0 })).toBe("prCreated")
    expect(hooks.part({ ...pr, status: "completed", exit: 0 })).toBeUndefined()
  })

  it("classifies a part once across output updates", () => {
    let calls = 0
    const hooks = new AudioHooks(() => {
      calls++
      return defaults
    })
    const deploy = { ...running, command: "bun run deploy", started: false }
    expect(hooks.part(deploy)).toBeUndefined()
    expect(hooks.part({ ...deploy, started: true })).toBe("deployStart")
    expect(hooks.part({ ...deploy, started: true })).toBeUndefined()
    expect(hooks.part({ ...deploy, status: "completed", exit: 0 })).toBe("deployComplete")
    expect(calls).toBe(1)
  })
})

describe("background processes", () => {
  it("plays only on a transition from a live status to exited or failed", () => {
    const hooks = new AudioHooks(() => defaults)
    expect(hooks.process({ id: "a", status: "running" })).toBeUndefined()
    expect(hooks.process({ id: "a", status: "exited" })).toBe("backgroundDone")
    expect(hooks.process({ id: "a", status: "failed" })).toBeUndefined()
    expect(hooks.process({ id: "b", status: "starting" })).toBeUndefined()
    expect(hooks.process({ id: "b", status: "failed" })).toBe("backgroundFailed")
  })

  it("stays silent for stopped and for a terminal status without history", () => {
    const hooks = new AudioHooks(() => defaults)
    expect(hooks.process({ id: "a", status: "stopping" })).toBeUndefined()
    expect(hooks.process({ id: "a", status: "stopped" })).toBeUndefined()
    expect(hooks.process({ id: "b", status: "exited" })).toBeUndefined()
  })

  it("forgets deleted processes", () => {
    const hooks = new AudioHooks(() => defaults)
    hooks.process({ id: "a", status: "running" })
    hooks.deleted("a")
    expect(hooks.process({ id: "a", status: "exited" })).toBeUndefined()
  })

  it("bounds remembered ids when finished processes are never deleted", () => {
    const hooks = new AudioHooks(() => defaults)
    hooks.process({ id: "old", status: "running" })
    for (let i = 0; i < 1100; i++) hooks.process({ id: `p${i}`, status: "running" })
    expect(hooks.process({ id: "old", status: "exited" })).toBeUndefined()
  })
})

describe("compaction", () => {
  it("plays only for automatic compaction, once per part", () => {
    const hooks = new AudioHooks(() => defaults)
    expect(hooks.part({ id: "c1", type: "compaction", auto: true })).toBe("compaction")
    expect(hooks.part({ id: "c1", type: "compaction", auto: true })).toBeUndefined()
    expect(hooks.part({ id: "c2", type: "compaction", auto: false })).toBeUndefined()
  })
})

describe("sound map helpers", () => {
  it("resolves relative and absolute paths inside the folder only", () => {
    const dir = path.resolve("sounds")
    expect(resolveSoundFile(dir, "a.wav")).toBe(path.resolve(dir, "a.wav"))
    expect(resolveSoundFile(dir, path.join("sub", "a.wav"))).toBe(path.resolve(dir, "sub", "a.wav"))
    expect(resolveSoundFile(dir, path.join("..", "a.wav"))).toBeUndefined()
    expect(resolveSoundFile("", "a.wav")).toBeUndefined()
    const absolute = path.resolve("outside", "a.wav")
    expect(resolveSoundFile("", absolute)).toBe(absolute)
  })

  it("gates command triggers by source but never attention triggers", () => {
    expect(sourceAllowed("buildSuccess", "agent", ["tasks"])).toBe(false)
    expect(sourceAllowed("buildSuccess", "tasks", ["tasks"])).toBe(true)
    expect(sourceAllowed("done", "terminal", [])).toBe(true)
    expect(sourceAllowed("intro", "terminal", [])).toBe(true)
    expect(isCommandTrigger("commit")).toBe(true)
    expect(isCommandTrigger("compaction")).toBe(false)
    expect(isCommandTrigger("intro")).toBe(false)
  })

  it("lists all trigger map keys once", () => {
    expect(new Set(SoundTriggers).size).toBe(SoundTriggers.length)
    expect(SoundTriggers).toHaveLength(20)
  })
})

describe("sound plan", () => {
  const dir = path.resolve("sounds")
  const at = (name: string) => path.resolve(dir, name)
  const exists =
    (...files: string[]) =>
    (file: string) =>
      files.includes(file)

  it("uses the bundled subagent sounds when the map is empty", () => {
    const p = plan("subagent_done", dir, {}, exists())
    expect(p.bundled).toBe("subagent_done")
    expect(p.silent).toBeUndefined()

    const failed = plan("subagent_error", dir, {}, exists())
    expect(failed.bundled).toBe("subagent_error")
    expect(failed.silent).toBeUndefined()
  })

  it("does not substitute a bundled file for a missing custom map entry", () => {
    const bundled = path.resolve("audio-wav")
    const missing = path.resolve(dir, "alert-01.wav")
    const p = plan(
      "buildSuccess",
      dir,
      { buildSuccess: "alert-01.wav" },
      (file) => file === path.resolve(bundled, "alert-01.wav"),
      bundled,
    )
    expect(p.file).toBeUndefined()
    expect(p.silent).toBe(true)
    expect(p.missing).toBe(missing)
  })

  it("falls back to a bundled intro", () => {
    const bundled = path.resolve("audio-wav")
    const event = path.resolve(bundled, "voice_pack/voice/01_task_complete.wav")
    const intro = path.resolve(bundled, "voice_pack/intro/I01_double_beep_high.wav")
    const p = plan(
      "done",
      "",
      { done: "voice_pack/voice/01_task_complete.wav", intro: "voice_pack/intro/I01_double_beep_high.wav" },
      exists(event, intro),
      bundled,
    )
    expect(p.file).toBe(event)
    expect(p.intro).toBe(intro)
  })

  it("keeps intro and voice-pack files separate", async () => {
    const pack = await readVoicePack(path.resolve(import.meta.dir, "../../audio-wav"))
    expect(pack.intro.every((file) => file.startsWith("voice_pack/intro/"))).toBe(true)
    for (const trigger of SoundTriggers) {
      if (trigger === "intro") continue
      expect(pack[trigger].every((file) => file.startsWith("voice_pack/voice/"))).toBe(true)
    }
  })

  it("groups packaged WAVs by slot and ignores unknown files", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "kilo-pack-"))
    const voice = path.join(root, "voice_pack", "voice")
    const intro = path.join(root, "voice_pack", "intro")
    await mkdir(voice, { recursive: true })
    await mkdir(intro, { recursive: true })
    await writeFile(path.join(voice, "01_task_complete.wav"), "")
    await writeFile(path.join(voice, "22b_subagent_operation_complete.wav"), "")
    await writeFile(path.join(voice, "22a_subagent_task_complete.wav"), "")
    await writeFile(path.join(voice, "23a_subagent_error.wav"), "")
    await writeFile(path.join(voice, "12_merge_conflict_detected.wav"), "")
    await writeFile(path.join(voice, "notes.txt"), "")
    await mkdir(path.join(voice, "22_folder.wav"))
    await writeFile(path.join(intro, "I01_double_beep_high.wav"), "")
    await writeFile(path.join(intro, "C01_click_static_beep_low.wav"), "")

    const pack = await readVoicePack(root)

    expect(pack.done).toEqual(["voice_pack/voice/01_task_complete.wav"])
    expect(pack.subagent_done).toEqual([
      "voice_pack/voice/22a_subagent_task_complete.wav",
      "voice_pack/voice/22b_subagent_operation_complete.wav",
    ])
    expect(pack.subagent_error).toEqual(["voice_pack/voice/23a_subagent_error.wav"])
    expect(pack.intro).toEqual([
      "voice_pack/intro/C01_click_static_beep_low.wav",
      "voice_pack/intro/I01_double_beep_high.wav",
    ])
    expect(pack.commit).toEqual([])
    await rm(root, { recursive: true, force: true })
  })

  it("returns empty pack lists when the folders are missing", async () => {
    const root = path.join(tmpdir(), `kilo-pack-missing-${Date.now()}`)
    const pack = await readVoicePack(root)
    expect(Object.values(pack).every((files) => files.length === 0)).toBe(true)
  })

  it("falls back to the bundled voice pack when the custom folder misses the file", () => {
    const bundled = path.resolve("audio-wav")
    const file = path.resolve(bundled, "voice_pack/voice/01_task_complete.wav")
    const p = plan("done", dir, { done: "voice_pack/voice/01_task_complete.wav" }, exists(file), bundled)
    expect(p.file).toBe(file)
  })

  it("puts intro before a mapped voice-pack event", () => {
    const file = "voice_pack/voice/02_build_successful.wav"
    const p = plan("buildSuccess", dir, { buildSuccess: file, intro: "i.wav" }, exists(at(file), at("i.wav")))
    expect(p.file).toBe(at(file))
    expect(p.intro).toBe(at("i.wav"))
    expect(p.silent).toBeUndefined()
  })

  it("does not put intro before a custom mapped event", () => {
    const p = plan("buildSuccess", dir, { buildSuccess: "a.wav", intro: "i.wav" }, exists(at("a.wav"), at("i.wav")))
    expect(p.file).toBe(at("a.wav"))
    expect(p.intro).toBeUndefined()
    expect(p.silent).toBeUndefined()
  })

  it("does not put intro before the bundled fallback for base triggers", () => {
    const p = plan("done", dir, { intro: "i.wav" }, exists(at("i.wav")))
    expect(p.bundled).toBe("done")
    expect(p.intro).toBeUndefined()
  })

  it("silences any trigger explicitly set to none", () => {
    for (const trigger of ["done", "buildSuccess"] as const) {
      const p = plan(trigger, dir, { [trigger]: SoundMapSilent, intro: "i.wav" }, exists(at("i.wav")))
      expect(p.silent).toBe(true)
      expect(p.bundled).toBeUndefined()
      expect(p.intro).toBeUndefined()
      expect(p.missing).toBeUndefined()
      expect(p.invalid).toBeUndefined()
    }
  })

  it("stays silent and skips intro when a command event has no sound", () => {
    const p = plan("buildSuccess", dir, { intro: "i.wav" }, exists(at("i.wav")))
    expect(p.silent).toBe(true)
    expect(p.intro).toBeUndefined()
  })

  it("reports a missing event file and skips intro for non-base triggers", () => {
    const p = plan("buildSuccess", dir, { buildSuccess: "x.wav", intro: "i.wav" }, exists(at("i.wav")))
    expect(p.silent).toBe(true)
    expect(p.missing).toBe(at("x.wav"))
    expect(p.intro).toBeUndefined()
  })

  it("reports an invalid event path for base triggers but keeps the fallback", () => {
    const p = plan("done", dir, { done: "../x.wav", intro: "i.wav" }, exists(at("i.wav")))
    expect(p.bundled).toBe("done")
    expect(p.invalid).toBe("../x.wav")
    expect(p.intro).toBeUndefined()
  })

  it("keeps the fallback without intro when a base event file is missing", () => {
    const p = plan("done", dir, { done: "x.wav", intro: "i.wav" }, exists(at("i.wav")))
    expect(p.bundled).toBe("done")
    expect(p.missing).toBe(at("x.wav"))
    expect(p.intro).toBeUndefined()
  })

  it("drops the intro when a missing voice-pack event falls back to the bundled sound", () => {
    const p = plan("done", dir, { done: "voice_pack/voice/01_task_complete.wav", intro: "i.wav" }, exists(at("i.wav")))
    expect(p.bundled).toBe("done")
    expect(p.missing).toBe(at("voice_pack/voice/01_task_complete.wav"))
    expect(p.intro).toBeUndefined()
  })

  it("uses the intro file as the event for the intro slot without doubling it", () => {
    const file = "voice_pack/intro/I01_double_beep_high.wav"
    const p = plan("intro", dir, { intro: file }, exists(at(file)))
    expect(p.file).toBe(at(file))
    expect(p.intro).toBeUndefined()
    expect(plan("intro", dir, {}, exists()).silent).toBe(true)
  })

  it("treats an intro set to none as no intro", () => {
    const file = "voice_pack/voice/02_build_successful.wav"
    const p = plan("buildSuccess", dir, { buildSuccess: file, intro: SoundMapSilent }, exists(at(file)))
    expect(p.file).toBe(at(file))
    expect(p.intro).toBeUndefined()
    expect(p.introMissing).toBeUndefined()
    expect(p.introInvalid).toBeUndefined()
  })

  it("keeps the event when the intro file is missing", () => {
    const file = "voice_pack/voice/02_build_successful.wav"
    const p = plan("buildSuccess", dir, { buildSuccess: file, intro: "i.wav" }, exists(at(file)))
    expect(p.file).toBe(at(file))
    expect(p.intro).toBeUndefined()
    expect(p.introMissing).toBe(at("i.wav"))
  })
})

describe("default command rules", () => {
  const table: Array<[string, CommandKind | undefined]> = [
    ["npm test", "test"],
    ["pnpm test", "test"],
    ["yarn test", "test"],
    ["bun test ./x.test.ts", "test"],
    ["npm run test:unit", "test"],
    ["bun run test:unit ./x", "test"],
    ["vitest", "test"],
    ["npx vitest", "test"],
    ["jest", "test"],
    ["pytest -v", "test"],
    ["cargo test", "test"],
    ["go test -v ./...", "test"],
    ["dotnet test", "test"],
    ["./gradlew test", "test"],
    ["./gradlew clean test", "test"],
    ["./gradlew :app:test", "test"],
    ["gradle check", "test"],
    ["mvn test", "test"],
    ["./mvnw test", "test"],
    ["make test", "test"],
    ["make CI=1 test", "test"],
    ["playwright test", "test"],
    ["npx playwright test", "test"],
    ["pnpm test:unit", "test"],
    ["yarn test:e2e", "test"],
    ["bun test:unit", "test"],
    ["pnpm exec vitest run", "test"],
    ["npm exec jest", "test"],
    ["yarn exec jest", "test"],
    ["bunx jest", "test"],
    ["bunx playwright test", "test"],
    ["pnpm vitest run", "test"],
    ["yarn jest", "test"],
    ["pnpm --filter web test", "test"],
    ["./gradlew testDebugUnitTest", "test"],
    ["./gradlew :app:testDebugUnitTest", "test"],
    ["./gradlew connectedAndroidTest", "test"],
    ["mvn -Dtest=FooTest test", "test"],
    ["python -m pytest", "test"],
    ["uv run pytest -q", "test"],
    ["poetry run pytest", "test"],
    ["tsc --noEmit", "typecheck"],
    ["npx tsc --noEmit", "typecheck"],
    ["bun run typecheck", "typecheck"],
    ["tsc7", "typecheck"],
    ["tsgo", "typecheck"],
    ["vue-tsc", "typecheck"],
    ["mypy .", "typecheck"],
    ["pyright", "typecheck"],
    ["pnpm type-check", "typecheck"],
    ["yarn type-check", "typecheck"],
    ["pnpm tsc --noEmit", "typecheck"],
    ["yarn tsc --noEmit", "typecheck"],
    ["bunx tsc7 --noEmit", "typecheck"],
    ["bunx tsgo --noEmit", "typecheck"],
    ["npm exec -- tsc --noEmit", "typecheck"],
    ["python -m mypy src", "typecheck"],
    ["pnpm --filter web typecheck", "typecheck"],
    ["npm run build", "build"],
    ["bun run build:prod", "build"],
    ["vite build", "build"],
    ["next build", "build"],
    ["cargo build --release", "build"],
    ["go build ./...", "build"],
    ["dotnet build", "build"],
    ["./gradlew build", "build"],
    ["./gradlew clean build", "build"],
    ["./gradlew build -x test", "build"],
    ["mvn clean install", "build"],
    ["make", "build"],
    ["make build", "build"],
    ["webpack", "build"],
    ["esbuild", "build"],
    ["bun run compile", "build"],
    ["bun run package", "build"],
    ["mvn clean install -DskipTests", "build"],
    ["mvn -DskipTests package", "build"],
    ["mvn clean package -Dmaven.test.skip=true", "build"],
    ["./mvnw clean install -DskipTests", "build"],
    ["./gradlew build -x integrationTest", "build"],
    ["./gradlew assembleDebug", "build"],
    ["./gradlew build -x check", "build"],
    ["./gradlew build --configuration-cache", "build"],
    ["make -j8", "build"],
    ["make -j16", "build"],
    ["make -j$(nproc)", "build"],
    ["pnpm build:prod", "build"],
    ["yarn build:web", "build"],
    ["pnpm compile", "build"],
    ["npx vite build", "build"],
    ["npx next build", "build"],
    ["pnpm exec next build", "build"],
    ["pnpm -r build", "build"],
    ["yarn workspace web build", "build"],
    ["npm --prefix apps/web run build", "build"],
    ["wrangler deploy", "deploy"],
    ["vercel", "deploy"],
    ["vercel --prod", "deploy"],
    ["vercel deploy", "deploy"],
    ["vercel --cwd apps/web --prod", "deploy"],
    ["netlify deploy --prod", "deploy"],
    ["fly deploy", "deploy"],
    ["firebase deploy", "deploy"],
    ["kubectl apply -f x.yaml", "deploy"],
    ["helm upgrade app chart", "deploy"],
    ["serverless deploy", "deploy"],
    ["npm run deploy", "deploy"],
    ["npx wrangler deploy", "deploy"],
    ["bunx wrangler deploy", "deploy"],
    ["npx vercel --prod", "deploy"],
    ["npx firebase deploy --only hosting", "deploy"],
    ["npx netlify deploy --prod", "deploy"],
    ["pnpm dlx wrangler deploy", "deploy"],
    ["vercel --yes", "deploy"],
    ["vercel --cwd apps/web deploy", "deploy"],
    ["git commit -m x", "commit"],
    ["git -C ../repo commit -m x", "commit"],
    ["gh pr create --fill", "pr"],
    ["npm test --help", undefined],
    ["npx tsc --version", undefined],
    ["wrangler deploy --dry-run", undefined],
    ["git commit --dry-run", undefined],
    ["vercel ls", undefined],
    ["vercel login", undefined],
    ["vercel link", undefined],
    ["vercel env pull", undefined],
    ["vercel --cwd apps/web env pull", undefined],
    ["vercel dev", undefined],
    ["make clean", undefined],
    ["make install", undefined],
    ["./gradlew dependencies", undefined],
    ["npm run builder", undefined],
    ["npm run lint", undefined],
    ["git push", undefined],
    ["./gradlew spotlessCheck", undefined],
    ["./gradlew ktlintCheck", undefined],
    ["./gradlew compileTestJava", undefined],
    ["./gradlew buildEnvironment", undefined],
    ["./gradlew dependencies --configuration testRuntimeClasspath", undefined],
    ["./gradlew dependencyInsight --dependency junit --configuration testCompileClasspath", undefined],
    ["pnpm add -D vitest", undefined],
    ["yarn add -D jest", undefined],
    ["bun add -d vitest", undefined],
    ["npm install -D jest", undefined],
    ["pnpm deploy ./out", undefined],
    ["mvn dependency:tree", undefined],
    ["pnpm add -D testcontainers", undefined],
    ["yarn add @testing-library/react", undefined],
    ["npx create-next-app my-app", undefined],
    ["npx eslint .", undefined],
    ["uv run ruff check", undefined],
    ["python -m pip install pytest", undefined],
    ["ls node_modules/vitest", undefined],
    ["cat vitest.config.ts", undefined],
  ]

  it.each(table)("%s -> %s", (command, kind) => {
    expect(classify(command, defaults)?.kind).toBe(kind)
  })

  it.each([
    ["cd x && npm test", "exact"],
    ["Set-Location x; npm test", "exact"],
    ["source .venv/bin/activate && pytest", "exact"],
    ["npm install && npm test", "success"],
    ["npm test | tail", "silent"],
    ["npm test || true", "silent"],
  ])("%s exits %s", (command, exit) => {
    expect(classify(command, defaults)?.exit).toBe(exit)
  })
})
