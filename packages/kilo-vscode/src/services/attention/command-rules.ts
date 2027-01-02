// fork_change - new file

export type CommandKind = "build" | "test" | "typecheck" | "deploy" | "commit" | "pr"
export type RuleAction = CommandKind | "setup" | "none"

export type CommandRule = { pattern: string; action: RuleAction }

const row = (pattern: string, action: RuleAction): CommandRule => ({ pattern, action })
const each = (prefixes: string[], rules: CommandRule[]) =>
  prefixes.flatMap((prefix) => rules.map((rule) => row(`${prefix}${rule.pattern}`, rule.action)))

// Node tools run directly, through a package runner, or as a pnpm/yarn local bin.
const node = [
  row("vitest *", "test"),
  row("jest *", "test"),
  row("playwright test *", "test"),
  row("tsc *", "typecheck"),
  row("tsc7 *", "typecheck"),
  row("tsgo *", "typecheck"),
  row("vue-tsc *", "typecheck"),
  row("pyright *", "typecheck"),
  row("webpack *", "build"),
  row("esbuild *", "build"),
  row("vite build *", "build"),
  row("next build *", "build"),
  row("wrangler deploy *", "deploy"),
  row("wrangler publish *", "deploy"),
  row("netlify deploy *", "deploy"),
  row("firebase deploy *", "deploy"),
  row("serverless deploy *", "deploy"),
  row("sls deploy *", "deploy"),
  row("vercel", "deploy"),
  row("vercel --yes", "deploy"),
  row("vercel deploy *", "deploy"),
  row("vercel * deploy *", "deploy"),
  row("vercel --prod *", "deploy"),
  row("vercel * --prod *", "deploy"),
]
// The `*` after a runner skips its own flags: `npx -y`, `npx -p pkg`, `npm exec --`.
const runners = ["npx *", "bunx *", "npm exec *", "pnpm exec *", "pnpm dlx *", "yarn exec *", "yarn dlx *"]
// Anchored right after the manager, so `pnpm add -D vitest` stays silent.
const bins = ["pnpm ", "yarn "]

const python = [row("pytest *", "test"), row("mypy *", "typecheck")]
const interpreters = ["python -m ", "python3 -m ", "py -m ", "uv run *", "poetry run *", "pipenv run *"]

// Package scripts by name. pnpm, yarn and bun run them without `run`; npm only `npm test`.
const scripts = [
  row("test*", "test"),
  row("typecheck *", "typecheck"),
  row("type-check *", "typecheck"),
  row("tsc *", "typecheck"),
  row("build *", "build"),
  row("build:*", "build"),
  row("build-*", "build"),
  row("build_*", "build"),
  row("compile *", "build"),
  row("package *", "build"),
]
// Only with `run`: `pnpm deploy` is pnpm's own command that copies a package, not a release.
const deploys = [row("deploy *", "deploy"), row("deploy:*", "deploy")]
const managers = ["npm", "pnpm", "yarn", "bun"]
// Workspace forms: `pnpm --filter web test`, `yarn workspace web build`, `npm -w web run build`.
const filtered = [row("* test *", "test"), row("* typecheck *", "typecheck"), row("* build *", "build")]

// Maven goals are whole words, so `-DskipTests` never reads as a test run.
const maven = [
  ...["install", "package", "verify", "compile"].flatMap((goal) => [
    row(`${goal} *`, "build"),
    row(`* ${goal} *`, "build"),
  ]),
  row("test *", "test"),
  row("* test *", "test"),
]

// Gradle tasks start a word or follow a project path (`:app:test`); `test*` covers `testDebugUnitTest`.
const gradle = [
  ...["build *", "assemble*"].flatMap((task) => [
    row(task, "build"),
    row(`* ${task}`, "build"),
    row(`*:${task}`, "build"),
  ]),
  ...["test*", "check *"].flatMap((task) => [row(task, "test"), row(`* ${task}`, "test"), row(`*:${task}`, "test")]),
  row("*connected*AndroidTest *", "test"),
  row("*-x test*", "build"),
  row("*-x check*", "build"),
  row("*--exclude-task test*", "build"),
  row("*--configuration *", "none"),
]

export const defaults: CommandRule[] = [
  row("cd *", "setup"),
  row("set-location *", "setup"),
  row("pushd *", "setup"),
  row("export *", "setup"),
  row("source *", "setup"),
  row(". *", "setup"),
  row("nvm *", "setup"),
  row("conda *", "setup"),

  ...node,
  ...each(runners, node),
  ...each(bins, node),
  ...python,
  ...each(interpreters, python),

  row("npm test *", "test"),
  ...each(["pnpm ", "yarn ", "bun "], scripts),
  ...each(
    managers.map((manager) => `${manager} run `),
    [...scripts, ...deploys],
  ),
  ...each(
    managers.map((manager) => `${manager} `),
    filtered,
  ),

  row("cargo test *", "test"),
  row("cargo build *", "build"),
  row("go test *", "test"),
  row("go build *", "build"),
  row("dotnet test *", "test"),
  row("dotnet build *", "build"),
  row("fly deploy *", "deploy"),
  row("flyctl deploy *", "deploy"),
  row("kubectl apply *", "deploy"),
  row("helm upgrade *", "deploy"),
  row("helm install *", "deploy"),
  ...each(["mvn ", "mvnw "], maven),
  ...each(["gradle ", "gradlew "], gradle),

  row("make", "build"),
  row("make -j?", "build"),
  row("make -j??", "build"),
  row("make -j$(nproc)", "build"),
  row("make all *", "build"),
  row("make build*", "build"),
  row("make test*", "test"),
  row("make check *", "test"),
  row("make * test*", "test"),

  row("git commit *", "commit"),
  row("git -* commit *", "commit"),
  row("gh pr create *", "pr"),

  row("* --help*", "none"),
  row("* --version*", "none"),
  row("* --dry-run*", "none"),
]
