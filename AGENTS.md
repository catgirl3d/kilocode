# AGENTS.md

Kilo CLI is an open source AI coding agent that generates code from natural language, automates tasks, and supports 500+ AI models.

- ALWAYS USE PARALLEL TOOLS WHEN APPLICABLE.
- The default branch in this repo is `main`.
- Prefer automation: execute requested actions without confirmation unless blocked by missing info or safety/irreversibility.
- You may be running in a git worktree. All changes must be made in your current working directory — never modify files in the main repo checkout.
- **Exempt Files (NO MARKERS)**: Never put `fork_change` or `kilocode_change` comments inside test files (`*.test.ts`, `*.spec.ts`, `test/`, `tests/`), fixtures, Markdown docs (`*.md`), JSON/YAML configs, or Storybook stories — they are completely exempt from all markers.

## Build and Dev

- **Dev**: `bun run dev` (runs from root) or `bun run --cwd packages/opencode --conditions=browser src/index.ts`
- **Dev with params**: `bun dev -- help`
- **Extension**: `bun run extension` (build + launch VS Code with the extension in dev mode). Pass `--no-build` to skip the build. When asked to run an isolated VS Code/Kilo environment, use the CLI scripts instead of interactive launch configs: `bun run extension:isolated` reuses `.kilo-dev/`, and `bun run extension:isolated:clean` clears `.kilo-dev/` first. Pass an optional workspace path after `--`, for example `bun run extension:isolated -- ../sample-project`.
- **Typecheck**: `bun run typecheck` (Turbo uses `tsgo`, not `tsc`). The root script excludes `@kilocode/kilo-jetbrains`; use this filtered command instead of unfiltered `bun turbo typecheck`. It does not require Java.
- **JetBrains checks**: Gradle/Java typechecks and tests are disabled in this fork. The package's `typecheck`, `test`, and `test:ci` scripts are removed. Do not bypass that removal with direct `gradlew`, CI scripts, Java probes, or JDK installation for validation. Build scripts and wrappers remain for explicitly requested JetBrains builds, not automatic checks. Report JetBrains changes as unverified rather than claiming a skipped check passed.
- **CLI tests**: Use targeted tests for changed contracts and their direct consumers. The complete CLI suite is forbidden unless the user explicitly requests it; this applies to the coordinator and all subagents, including during rebases. For an explicitly requested full run, use `bun run test` from `packages/opencode/` (NOT from root -- root blocks tests). This is the isolated per-file runner (`script/test-runner.ts`); unfiltered `bun test` runs every file in one shared process and cross-contaminates state. Generic requests to implement, rebase, or verify changes do not authorize a full CLI run. Splitting the full suite into batches or using a wrapper does not bypass this restriction; permission for one run does not authorize automatic reruns.
- **Single test**: `bun test ./test/tool/tool-define.test.ts` from `packages/opencode/`
- **CLI build artifact size check**: after `bun run script/build.ts --single --skip-install` in `packages/opencode/`, use `du -h dist/*/*/bin/kilo` (scoped package output lives under `dist/@kilocode/`)
- **SDK regen**: After changing server endpoints in `packages/opencode/src/server/`, run `./script/generate.ts` from root to regenerate `packages/sdk/js/`
- **Knip** (unused exports): `bun run knip` from `packages/kilo-vscode/`. CI runs this — all exported types/functions must be imported somewhere. Remove or unexport unused exports before pushing.
- **Source links**: After adding or changing URLs in `packages/kilo-vscode/`, `packages/kilo-vscode/webview-ui/`, or `packages/opencode/src/`, run `bun run script/extract-source-links.ts` from the repo root and commit the updated `packages/kilo-docs/source-links.md`. CI runs this check — the build fails if the file is stale.
- **kilocode_change check**: `bun run check-kilocode-change` from `packages/kilo-vscode/`. CI runs this — `kilocode_change` is a marker for upstream merge conflicts and must not appear in `packages/kilo-vscode/` or `packages/kilo-ui/` (these are entirely Kilo Code additions). Remove the markers before pushing.
- **opencode annotation check**: `bun run script/check-opencode-annotations.ts --worktree` from repo root when verifying local agent changes. CI runs `bun run script/check-opencode-annotations.ts` on PRs touching `packages/opencode/` — every Kilo-specific change in shared opencode files must be annotated with `kilocode_change` markers. Exempt paths (no markers needed): `packages/opencode/src/kilocode/`, `packages/opencode/test/kilocode/`, and any path containing `kilocode` in the name.
- **Mandatory shared-source annotation check**: Before reporting shared OpenCode changes ready or committing them, always run `bun run script/check-opencode-annotations.ts --worktree` after the final edit. `check-kilocode-change.ts` is a separate guard for `kilo-vscode`/`kilo-ui` and does not replace this check. Do not proceed while it reports an unannotated Kilo change or unbalanced marker block.
- **Effect facade ratchet**: Do not add runtime-backed Promise facades to shared `packages/opencode/src` Effect services; use service dependencies, `AppRuntime`, or Kilo-owned boundaries. Run `bun run script/check-opencode-promise-facades.ts` when touching service adapters.
- **workflow allowlist**: `bun run script/check-workflows.ts` from repo root. CI runs this as part of the annotations workflow — any `.yml` / `.yaml` file added to or removed from `.github/workflows/` must be reflected in the hardcoded list in `script/check-workflows.ts`. Prevents upstream-merged workflows from silently starting to run in our CI.
- **Backend/SDK programmatic testing**: see [TESTING.md](./TESTING.md) for spawning the local main-branch backend (`bun dev serve`) and driving it via `curl` — use this instead of `kilo serve` (prod binary) when testing backend fixes.

## Quality Checks

Before saying an implementation is ready, run the smallest relevant checks that can catch lint, typecheck, and test failures for the touched package. Do not rely on manual extension launch to discover build problems. Fix failures you introduced before the final response, or state exactly which check is still failing or could not be run.

During fork rebases, follow `FORK_REBASE.md`: start with known risks and update the check plan at actual stops. Executors may run assigned local checks with a concrete scope, working directory, and budget; heavy checks stay with the coordinator or one designated validator, one process at a time. Do not default to full aggregates or run tests just to measure duration. `docs/REBASE_LESSONS_08_10_26.md` records the incidents behind these rules.

| Area | Checks |
|---|---|
| Root / cross-package | `bun run lint`, `bun run typecheck` |
| CLI | From `packages/opencode/`: `bun run typecheck` and targeted `bun test ./path/to/file.test.ts` (single file is safe in its own process). Full `bun run test` only on the user's explicit request. |
| VS Code extension | From `packages/kilo-vscode/`: `bun run typecheck`, `bun run lint`, `bun run test:unit` or `bun run test` |
| Extension build/package | From `packages/kilo-vscode/`: `bun run compile` or `bun run package` when touching build, packaging, SDK, or webview integration paths |
| JetBrains plugin | Validation disabled in this fork. Do not run Gradle/Java checks; report the verification gap if this package changes. |
| CI/local guards | Run affected guards documented above, such as `bun run knip`, `bun run check-kilocode-change`, `bun run script/check-opencode-annotations.ts --worktree`, or source link extraction |
| Client E2E | Headless Docker runners: `bun run e2e:cli -- --list`, `bun run e2e:vscode -- --list`, `bun run e2e:jetbrains -- --list`, then targeted selectors; see the [client-e2e skill](.kilo/skills/client-e2e/SKILL.md). Standalone; do not add to CI workflows. |

The full `bun run test:unit` in `packages/kilo-vscode/` takes several minutes. When it fails, read `packages/kilo-vscode/test-results/unit-failures.txt`: it lists every failure with `file:line`, the errors outside tests, and a rerun command. The full output is in `unit.log` next to it. Do not rerun the suite or search its output to find the failing tests; rerun only the listed files with `bun run test:unit ./tests/unit/<file>.test.ts`.

The `pre-push` hook checks formatting, forbidden markers, the committed fork diff, and types. It does not replace other required local guards.

**Fork rebase intermediate commits:** Defer final verification during replay, commit folding, or history surgery as specified in `FORK_REBASE.md`. Run the required final guards on the assembled tree before freezing it for review or pushing. Ordinary completed feature and documentation changes still require the relevant checks.

Never run root `bun test`; the root script prints `do not run tests from root` and exits with code 1. Use package-level tests instead.

### Client E2E

End-to-end test runners exist for all three clients. They run locally and in CI-like Linux/macOS Docker environments with `DISPLAY` unset and non-interactive stdin, and are standalone (not wired into `.github/workflows`; do not add or change CI workflows for them). Load the [client-e2e skill](.kilo/skills/client-e2e/SKILL.md) for prerequisites, selectors, artifacts, exit codes, VNC, and the JetBrains consent workflow.

| Client | Commands | Notes |
|---|---|---|
| CLI/TUI | `bun run e2e:cli -- --list`, `bun run e2e:cli -- <selectors>` | Docker Xvfb + Openbox + tmux; artifacts under `packages/opencode/.artifacts/`. |
| VS Code | `bun run e2e:vscode -- --list`, `bun run e2e:vscode -- <selectors>` | Docker Xvfb + loopback CDP; `report.json` and legacy `results.json`; `--native` keeps the legacy host path. |
| JetBrains | `bun run e2e:jetbrains -- --list`, `bun run e2e:jetbrains -- --accept-consent -- <selectors>` | Docker VNC/noVNC on loopback; fresh volumes require explicit `--accept-consent` (exit `3` otherwise); never starts a trial or sign-in. |

## Products

All products are clients of the **CLI** (`packages/opencode/`), which contains the AI agent runtime, HTTP server, and session management. Each client spawns or connects to a `kilo serve` process and communicates via HTTP + SSE using `@kilocode/sdk`.

| Product | Package | Description |
|---|---|---|
| Kilo CLI | `packages/opencode/` | Core engine. TUI, `kilo run`, `kilo serve`. Fork of upstream OpenCode. |
| Kilo VS Code Extension | `packages/kilo-vscode/` | VS Code extension. Bundles the CLI binary, spawns `kilo serve` as a child process. Includes the **Agent Manager** — a multi-session orchestration panel with git worktree isolation. |

**Agent Manager** refers to a feature inside `packages/kilo-vscode/` (extension code in `src/agent-manager/`, webview in `webview-ui/agent-manager/`). It is not a standalone product. See the extension's `AGENTS.md` for details.

In each VS Code extension host, one `KiloConnectionService` is created for the sidebar, every Kilo editor tab, and Agent Manager; it lazily starts and reuses one current `kilo serve` backend at a time. Agent Manager worktree sessions pass a directory context to this shared backend rather than starting one per worktree. State captured by the active service layer, such as Snapshot `trackState`, is shared across those requests; only directory-keyed `InstanceState` data is isolated.

Extension-specific settings should live in the Kilo extension settings, not default VS Code settings, unless they are intentionally VS Code-wide. Experimental flags should follow existing flag patterns, not VS Code settings; they usually belong in the Kilo Experimental settings section.

## Package Instructions

- When a task primarily touches `packages/kilo-jetbrains/`, read `packages/kilo-jetbrains/AGENTS.md` before planning or editing. It holds hard restrictions, a shared-code reuse index, and a skill/command index; load the matching `jetbrains-ui`, `jetbrains-session`, `jetbrains-arch`, or `jetbrains-dev` skill (or the `/release-jetbrains` command) for detailed guidance.

## Monorepo Structure

Turborepo + Bun workspaces. The packages you'll work with most:

| Package | Name | Purpose |
|---|---|---|
| `packages/opencode/` | `@kilocode/cli` | Core CLI -- agents, tools, sessions, server, TUI. This is where most work happens. |
| `packages/sdk/js/` | `@kilocode/sdk` | Auto-generated TypeScript SDK (client for the server API). Do not edit `src/gen/` by hand. |
| `packages/kilo-vscode/` | `kilo-code` | VS Code extension with sidebar chat + Agent Manager. See its own `AGENTS.md` for details. |
| `packages/kilo-gateway/` | `@kilocode/kilo-gateway` | Kilo auth, provider routing, API integration |
| `packages/kilo-telemetry/` | `@kilocode/kilo-telemetry` | PostHog analytics + OpenTelemetry |
| `packages/kilo-i18n/` | `@kilocode/kilo-i18n` | Internationalization / translations |
| `packages/kilo-ui/` | `@kilocode/kilo-ui` | SolidJS component library shared by the extension webview and docs screenshot stories |
| `packages/util/` | `@opencode-ai/util` | Shared utilities (error, path, retry, slug, etc.) |
| `packages/plugin/` | `@kilocode/plugin` | Plugin/tool interface definitions |

## Commits and PR Titles

Use conventional commit-style messages and PR titles: `type(scope): summary`.

Valid types are `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `perf`, and `style`. Always include a scope; [Commit Conventions](#commit-conventions) covers which one to use.

Examples: `fix(ui): simplify thinking toggle styling`, `docs(fork): update contributing guide`, `chore(sdk): regenerate types`.

## Style Guide

- Keep things in one function unless composable or reusable
- Avoid unnecessary destructuring. Instead of `const { a, b } = obj`, use `obj.a` and `obj.b` to preserve context
- Avoid possibly out-of-bounds array access. Instead of `array[index] ?? {}`, use `array.at(index) ?? {}`. Instead of `array[array.length - 1]`, use `array.at(-1)`
- Avoid `try`/`catch` where possible
- Avoid using the `any` type
- Prefer single word variable names where possible
- Use Bun APIs when possible, like `Bun.file()`
- Rely on type inference when possible; avoid explicit type annotations or interfaces unless necessary for exports or clarity
- Always use `Promise.withResolvers<T>()` to create deferred promises; all supported runtimes provide it. Never capture `resolve` and `reject` from a `new Promise` executor in external variables or object properties.
- Use `ref == null` to check for both `null` and `undefined` instead of `ref === undefined || ref === null`.

### Avoid let statements

Prefer `const`. Replace `let` + if/else assignment with a ternary or an IIFE. Reassignment is the only legitimate reason to reach for `let`.

### Naming Enforcement (Read This)

THIS RULE IS MANDATORY FOR AGENT WRITTEN CODE.

- Use single word names by default for new locals, params, and helper functions.
- Multi-word names are allowed only when a single word would be unclear or ambiguous.
- Do not introduce new camelCase compounds when a short single-word alternative is clear.
- Before finishing edits, review touched lines and shorten newly introduced identifiers where possible.
- Good short names to prefer: `pid`, `cfg`, `err`, `opts`, `dir`, `root`, `child`, `state`, `timeout`.
- Examples to avoid unless truly required: `inputPID`, `existingClient`, `connectTimeout`, `workerPath`.

### Avoid else statements

Prefer early returns (or an IIFE) over `else`. After an `if` that returns/throws, the `else` is redundant.

### No empty catch blocks

Never leave a `catch` block empty. An empty `catch` silently swallows errors and hides bugs. If you're tempted to write one, ask yourself:

1. Is the `try`/`catch` even needed? (prefer removing it)
2. Should the error be handled explicitly? (recover, retry, rethrow)
3. At minimum, log it via `log.error("...", { err })` so failures are visible — never `catch {}` or `catch (e) {}` with no body.

### Prefer single word naming

Default to a single-word name for variables, parameters, and helper functions. Reach for a multi-word name only when a single word would be genuinely ambiguous in context — not just because the longer name "reads nicer". The rule is about meaning, not character count: don't introduce camelCase compounds like `inputPID`, `existingClient`, `connectTimeout`, or `workerPath` when `pid`, `client`, `timeout`, or `path` is already clear from the surrounding code. See the "Naming Enforcement" section above for the preferred vocabulary.

## Testing

You MUST avoid using `mocks` as much as possible.
Tests MUST test actual implementation, do not duplicate logic into a test.

For VS Code UI changes, the optional external self-test harness is at https://github.com/Kilo-Org/vscode-extension-self-test (the `vscode-self-test` skill); it is not installed in this repository. Offer it as an optional extra and let the user decide whether to install or use it. The repository's built-in headless client E2E command (`bun run e2e:vscode`) is separate and needs no host display; see [Client E2E](#client-e2e).

## Bug Investigation

Treat reports, errors, and proposed fixes as evidence, not specifications.
For non-trivial bugs, trace the affected execution path to a confirmed source of truth and verify the cause against relevant history, contracts, or boundaries before editing.
Fix the confirmed cause in the narrowest owning layer; do not broaden the investigation or change adjacent behavior without evidence.

### Fix causes, not symptoms (mandatory)

A failing test, check, or CI guard is evidence. Making it pass without fixing its cause is FORBIDDEN!

- Never weaken a check to get green: no disabled, skipped, or deleted tests, assertions, rules, or guards; no new exemptions, allowlist entries, suppressions, or narrowed scans; no looser tolerances, thresholds, or timeouts; no expectations rewritten to match current behavior. 
- Never justify a failure in a comment ("intentional", "known", "until X") unless the user confirmed it.
- Find what broke the check and why (the check's own report, CI logs, `git log`/`git blame`), then fix the cause in the owning layer.
- If the only fix changes visible design or deliberate behavior (for example, resizing a control that fails WCAG `target-size`), stop and present the options to the user. Do not pick one yourself.
- If the check itself is wrong (verified false positive, obsolete contract), show the evidence and get the user's approval before changing it. If you cannot fix a failure, report it as failing.
- If the user decides the flagged behavior is intended, scope the exception to exactly the flagged elements and rule, and record the decision next to it. Never disable a rule for a whole story, file, or suite.

## Markdown Tables

Do not pad markdown table cells for column alignment. Use the compact form with single-space-padded content cells and a minimal separator row:

```
| Command | What it runs |
|---|---|
| `kilo serve` | The prod CLI on `$PATH`. |
```

Do **not** right-pad cells to line up columns:

```
| Command                       | What it runs             |
| ----------------------------- | ------------------------ |
| `kilo serve`                  | The prod CLI on `$PATH`. |
```

Padding makes every content change rewrite the entire table, which blows up diffs on untouched rows. Markdown files are excluded from prettier (see `.prettierignore`) so running the formatter won't re-pad them, and `script/check-md-table-padding.ts` enforces the rule in CI. Run `bun run script/check-md-table-padding.ts --fix` to auto-rewrite padded tables.

## Known formatting exceptions

- `packages/kilo-ui/src/components/message-part.tsx` intentionally fails `prettier --check`: four whitespace-only regions are inherited verbatim from `upstream/main`; do not reformat them, as `script/fork-audit.ts` rejects the resulting fake fork diff. Fork-added code in this file must remain Prettier-clean.

## Commit Conventions

[Conventional Commits](https://www.conventionalcommits.org/) with a scope on every commit: the package that owns most of the change (`vscode`, `cli`, `agent-manager`, `jetbrains`, `sdk`, `ui`, `i18n`, `kilo-docs`, `gateway`, `telemetry`, `desktop`) or the subsystem/tool that owns the user-visible behavior (for example `session`, `memory`, `task`, `snapshot`, `indexing`, `rebase`, `fork`, `advisor`). Prefer an existing scope over inventing a new one; these lists are examples, not a closed allowlist. Cross-package changes still take one scope — the area that owns the user-visible behavior; fork-wide maintenance uses `fork`.

## Changesets

User-facing changes (features, fixes, breaking changes) require a changeset file for release notes. Prefer one concise changeset per PR, grouping related changes when possible. Run `bunx changeset add` or manually create `.changeset/<slug>.md`. Use `patch` for bug fixes, `minor` for new features, `major` for breaking changes. See `.changeset/README.md` for details.

Changeset descriptions appear directly in release notes and are read by end users. Keep them concise and feature-oriented — describe **what changed from the user's perspective**, not implementation details. Write in imperative mood (e.g. "Support exporting conversations as markdown" not "Add a new export handler that serializes session messages to .md files").

## Pull Requests

PR descriptions should explain **what** changed, **why** the change is needed, and the intent or constraints a reviewer cannot infer from the diff alone. Keep simple PRs brief, but give non-trivial changes enough context to stand on their own. Skip file-by-file inventories, test result summaries, and anything obvious from the code itself.

## GitHub Issues

**FORBIDDEN: opening an issue, pull request, or comment in `Kilo-Org/kilocode`, `anomalyco/opencode`, or any other repository outside `catgirl3d/`, unless the user explicitly approved that exact post.**

- "Create an issue" without a named repository means this fork. Always pass the repository explicitly: `gh issue create -R catgirl3d/kilocode`.
- If a bug looks like it comes from upstream, tell the user. When the user asks for an issue about it, that issue still goes to this fork.
- Approval covers one post only. It does not carry over to follow-up issues, comments, or other sessions.
- This rule applies to every agent and subagent, and it overrides the skill below, including its Kilo-Org project boards.

When creating or managing GitHub issues for the VS Code extension or JetBrains plugin via `gh`, load `.kilo/skills/gh-issues/SKILL.md`. It covers templates, project boards (`VS Code Extension`, `Jetbrains Plugin`), title conventions, and the `gh auth refresh -s project` recovery path.

## Fork Merge Process

Kilo CLI is a fork of [opencode](https://github.com/anomalyco/opencode).

**Very important**: when planning or coding, update shared files with OpenCode as last resort! Everything is shared code from OpenCode, except folders that contain `kilo` in the name or have a parent directory that contains `kilo` in the name. Example of kilo specific folders: `packages/opencode/src/kilocode/` and `packages/kilo-docs/`. Always look for ways to implement your feature or fix in a way that minimizes changes to shared code.

### Minimizing Merge Conflicts

We regularly merge upstream changes from opencode. To minimize merge conflicts and keep the sync process smooth:

1. **Prefer `kilocode` directories** - Place Kilo-specific code in dedicated directories whenever possible:
   - `packages/opencode/src/kilocode/` - Kilo-specific source code
   - `packages/opencode/test/kilocode/` - Kilo-specific tests
   - `packages/kilo-gateway/` - The Kilo Gateway package

2. **Minimize changes to shared files** - When you must modify files that exist in upstream opencode, keep changes as small and isolated as possible.

3. **Use `kilocode_change` markers** - When modifying shared code, mark your changes with `kilocode_change` comments so they can be easily identified during merges.
   Do not use these markers in files within directories with kilo in the name

4. **Avoid restructuring upstream code** - Don't refactor or reorganize code that comes from opencode unless absolutely necessary.

5. **Mirror new config keys to the cloud schema** - When adding a `kilocode_change` key to `Config.Info` in `packages/opencode/src/config/config.ts`, also add the matching JSON Schema entry in `apps/web/src/app/config.json/extras.ts` in the [cloud repo](https://github.com/Kilo-Org/cloud). See [CLI Config Schema](packages/kilo-docs/pages/contributing/architecture/config-schema.md) for the step-by-step.

The goal is to keep our diff from upstream as small as possible, making regular merges straightforward and reducing the risk of conflicts.

### Git repo-local settings & conflict style

`bun install` configures repo-local Git settings via `script/setup-git.ts` (wired into `postinstall`):
- `merge.conflictStyle=zdiff3`: makes conflict markers include the common ancestor between `|||||||` and `=======`, which is what `script/upstream/` and `mergiraf` rely on for structural resolution and what makes manual resolution on shared opencode files tractable. If you've overridden it in your user config, the repo-local setting takes precedence — don't override it back.
- `core.editor=true`: disables interactive commit/rebase message editors so autonomous agent executions and subagents never deadlock on terminal editor prompts.

### Kilocode Change Markers

When editing shared upstream files, mark Kilo-specific lines with `kilocode_change` comments so future merges can find them. The basic forms are:

- Single line: `const value = 42 // kilocode_change`
- Multi-line block: wrap with `// kilocode_change start` / `// kilocode_change end`
- New file in a shared path: `// kilocode_change - new file` at the top
- JSX/TSX: use `{/* kilocode_change */}` (and `{/* kilocode_change start */}` / `end`)

Markers are NOT needed in paths that contain `kilocode` in the name (e.g. `packages/opencode/src/kilocode/`, `packages/opencode/test/kilocode/`) — these are entirely Kilo Code additions and won't conflict with upstream.

For decision rules on when to keep changes inline vs. extract Kilo logic, marker placement guidance, and verification commands, load `.kilo/skills/kilocode-merge-minimizer/SKILL.md`.

## Personal Fork Rules & Change Tracking

This repository is a personal fork of Kilo Code (`upstream/main`).

- **Fork Changelog & Changesets**:
  - Every custom feature, enhancement, or fix in this fork MUST be documented in `CHANGELOG-FORK.md`.
  - In addition, user-facing changes STILL require a changeset file in `.changeset/<slug>.md` (e.g. `"kilo-code": patch` or `minor`) describing the change from the user's perspective in imperative mood.
- **Kilo v2 portability**: upstream Kilo is moving onto the OpenCode v2 runtime (branch `upstream/v2`). At cutover the fork ports its features there. Design new fork features so that the port is a re-wire, not a rewrite:
  - Keep the feature's logic in a fork-owned module (`src/kilocode/`, `packages/kilo-*`). That module must not import v1 runtime internals such as session, `MessageV2`, provider, permission, bus or config services. The v1 wiring is a thin adapter: it converts v1 types to plain data and calls the core.
  - Do not grow fork logic inside upstream files, including upstream Kilo files such as `packages/kilo-memory/src/capture/redact.ts`. Add a call into a fork module instead.
  - In the PR description, not in code comments, name the v2 extension point the feature will use. That is a plugin hook from `packages/plugin/src/effect/` on `upstream/v2`, such as `session.hook("context")`, `session.hook("retry")` or a tool `execute.before` hook; a Kilo RPC; or "needs a seam" if no hook fits.
- **Generated SDK artifacts**:
  - Never commit order-only churn in `packages/sdk/openapi.json` or `packages/sdk/js/src/**/gen/` as part of a feature commit. After `./script/generate.ts`, inspect the generated diff; if it only reorders members or types, restore those files instead of committing them.
  - Exception: generation is deterministic, so a reorder that moves schemas shared with upstream back to their `upstream/main` order means the committed files are stale, not that generation is noisy. Fold such a reorder into the latest `fix(rebase): adapt fork tail to upstream v<version> drift` commit; never restore it, and never commit it in a feature commit or a separate tail commit.
  - Real generated changes belong to the feature commit that owns the source change, never to a separate generated-SDK tail commit.
- **Change Annotation Rules by Location**:
  - **Exempt Files & Folders (NEVER Add Markers)**:
    - All test files and fixtures (`*.test.ts`, `*.spec.ts`, `test/`, `tests/`, `fixture/`, `__snapshots__/`), Markdown docs (`*.md`), JSON/YAML configs, and Storybook stories are **completely exempt** from all markers — both for newly created files and for edits in existing upstream files. Never put `fork_change` or `kilocode_change` comments inside test files.
  - **New Fork Source Files**: Put `// fork_change - new file` (or `{/* fork_change - new file */}`, `# fork_change - new file`) on Line 1 of any new non-exempt source file created for this fork. In shared OpenCode directories, use `// kilocode_change - new file`.
  - **Edits in Existing Kilo Files**: When modifying existing upstream Kilo code in `packages/kilo-vscode/`, `packages/kilo-ui/`, or existing files in any other Kilo-owned path (a path part starting with `kilo-` or containing `kilocode`, e.g. `packages/opencode/src/kilocode/`, `packages/core/src/kilocode/`, `packages/kilo-gateway/`), mark only your added/changed blocks with `// fork_change` (or `// fork_change start` / `end`, `{/* fork_change */}`). In `src/kilocode/` and `kilo-gateway/`, historical `kilocode_change` comments from upstream Kilo Code (including Line 1 `// kilocode_change - new file` headers present in `upstream/main`) are preserved as-is.
  - **NEVER use `kilocode_change` in `packages/kilo-vscode/` or `packages/kilo-ui/`**: Doing so breaks CI `check-kilocode-change`.
  - **Shared OpenCode Files**: When editing shared upstream OpenCode files (`packages/opencode/src/` outside `kilocode/`), use `// kilocode_change` to satisfy `bun run script/check-opencode-annotations.ts`. To distinguish fork-authored changes from upstream Kilo Code, append a `[fork]` descriptor (e.g. `// kilocode_change start - [fork] <reason>` or `// kilocode_change - [fork] <reason>`). Both upstream and fork checker scripts ignore trailing commentary.
  - **Fork designation inside inherited Kilo regions**: When the fork adds or edits a line inside a `kilocode_change` region inherited from upstream, keep a `[fork]` designation on that line. Inside an open block use a bare trailing `// [fork]` comment (or one directly above the line) — do not repeat the `kilocode_change` word inside an open block, it reports as a redundant `[NESTED]` warning. Where the marker itself carries coverage (standalone inline marker or fork-authored block start), use the combined form `// kilocode_change - [fork] <reason>` / `// kilocode_change start - [fork] <reason>`. Lines inside fork-authored blocks need no per-line `[fork]`. List gaps with `bun run script/fork-audit.ts --worktree --designation-report` (read-only advisory; enforce for new and rebase-introduced changes — the historical backlog is intentionally not retrofitted).
  - **Prettier Stability**: Use block markers (`// fork_change start` / `end` on standalone lines) for multi-line expressions, hooks, and JSX to prevent Prettier from moving trailing comments onto inner lines during formatting.

- **Fork Rebase Protocol**:
  - When rebasing on `upstream/main`, strictly follow `FORK_REBASE.md`, including its Known Pitfalls. Use package-scoped executor sessions (reuse or rotate them as `FORK_REBASE.md` allows) and classify each stop as Mechanical, Bounded, or Deep. Mechanical stops may continue autonomously, and verbatim-union fast-path stops continue after the coordinator's comparison; Bounded candidates and implemented Deep decisions require coordinator approval before continue. All rebase continue steps MUST be strictly non-interactive (use `git -c core.editor=true rebase --continue`) to prevent agent deadlocks on editor prompts. Fork marker auditing and coverage reconciliation are deferred strictly to the post-rebase finalization pass — do not run full `fork-audit` on intermediate rebase stops; the finalization pass also checks `--designation-report` for fork lines that lost `[fork]` during conflict resolution. After any Bounded or Deep resolution, run the two specified final reviewers only after deterministic validation; do not launch them for conflict-free or Mechanical-only rebases. Do not run a default i18n scan.

### Agent Scope Discipline

- Every subagent assignment MUST define one concrete question, the allowed files or paths, the relevant behavior, and the checks required to answer it.
- Do not dispatch open-ended tasks to inspect the whole repository, every file, all contracts, all consumers, or every related subsystem. "Read everything" is not a valid task.
- For conflict-free and Mechanical-only rebases, use the coordinator's range-diff review and relevant checks without review subagents. During conflict resolution, use additional research agents only for a concrete unresolved Deep question; Bounded conflicts stay within their fixed local evidence boundary. After deterministic validation of any Bounded or Deep resolution, run exactly the two final reviewers required by `FORK_REBASE.md`.
- Give parallel agents distinct, non-overlapping questions. Stop an agent when its assigned scope is answered; report adjacent findings instead of expanding the investigation.
- Full-repository scans, broad test suites, or expanded context require explicit user approval. If the scope cannot be stated precisely, narrow the task before starting the agent.
- Do not attempt exhaustive full-file reading to prove the absence of unrelated regressions; rely on targeted diffs and package tests.

- **Finding Fork Changes & Verification**:
  - **Worktree audit (local verification)**: `bun run script/fork-audit.ts --worktree [path/to/file.ts]` audits working tree changes directly from disk against `merge-base(HEAD, upstream/main)` (or `--base=<ref>`), including untracked files and uncommitted edits. To audit only files changed locally relative to `HEAD` (including untracked files) while retaining upstream-based marker ownership, use `--worktree --select=agent-local`.
  - **Branch file selection**: use `--select=branch` to audit files changed on the `HEAD` side of `origin/main...HEAD` while retaining upstream-based marker ownership. Add `--worktree` to read the working-tree content of those branch-selected files; local-only and untracked files are not selected.
  - **Committed history audit (pre-push / after rebase)**: `bun run script/fork-audit.ts [path/to/file.ts]` without `--worktree` checks committed net fork diff `merge-base(HEAD, upstream/main)...HEAD` via `git show`.
  - An explicit `--base=<ref>` overrides the ownership comparison base (which defaults to `upstream/main`); it does not only select changed files. Do not use `--base=HEAD` or `--base=origin/main` to select local or branch files: committed fork markers can then appear redundant. Keep the `upstream` remote for rebase and deliberate upstream comparisons; do not remove it to silence local audit output.
  - **Ownership rule**: `fork-audit` derives fork ownership from the hunk-normalized diff, never from the markers themselves — a line that only gained or lost a marker is not a fork change, and a marker on such a line is rejected as redundant. Re-emitted (moved or churn) lines are matched against removed occurrences in the same file, and **one removed occurrence explains at most one added line**, so copies of lines that still exist upstream stay uncovered on purpose. A `fork_change` region may include unchanged upstream lines only when the narrowest legal region needs them (a complete construct, or a boundary that cannot hold a marker); such lines never become fork-owned. `--select` limits files without changing this ownership check. `--overwrap-report` lists every region split into allowed context vs captured code, with the captured upstream lines under each region; rename destinations are skipped and reported;
  - **Minimal capture and cohesion checks**: `[OVERWRAP]` (warning only; `FORK_AUDIT_OVERWRAP=error` makes it fatal) — a `fork_change` block captures upstream lines that a narrower legal region would leave outside; the warning lists those lines and the minimal regions to mark instead. Replaying real upstream history showed that marker layout changes rebase conflicts by only 1-2%, so fix it when cheap and do not retrofit old markers. `[SYNTAX]` (error) — the file gained parse errors relative to the merge-base, usually from `{/* */}` placed between JSX attributes; inside a tag use `/* fork_change */` or standalone `/* fork_change start */` lines. Region boundaries are only placed between whole statements, JSX children or attributes, object/array members, import/export specifiers, and class/interface/type members, so a change inside an operator chain, ternary, or call keeps its whole statement. Separate regions are fine at any distance; never merge neighbors across upstream lines. `[STRUCTURE_SPLIT]` (error) — a region must not start inside a construct, and must contain the complete construct (import declaration, if/else, JSX element, property, expression) unless it is a `fork_change` region that ends right after the construct's head or between whole members of its body: a changed signature, `if`/loop condition, JSX opening tag, or `{`/`[` opener may be marked without capturing the unchanged body; `[DETACHED_HEADER]` — any other region that ends inside a callable header. Regions may legally cover complete statements inside a function body. Historical `kilocode_change` regions keep the stricter whole-construct rule. Never add blank lines to dodge a gate, and never change code to satisfy the audit.
  - **Inline rule (writer parity)**: a `fork_change` region that holds exactly one changed line should use a trailing `// fork_change` marker instead of a start/end block; `--inline-report` lists such blocks as advisory `[INLINE]` candidates. Keep a block only when a trailing marker is not Prettier-stable (the line ends with `{`, `(`, `=>`, or a binary operator) or the position is JSX; then use a start/end block, which may end right after a changed head (signature, condition, opening tag) instead of wrapping the unchanged body. This mirrors the fork's own writer (`script/upstream/utils/markers.ts` appends the note for `range.start === range.end`) and prevents the single-line-block shredding pattern. Tooling directives (`prettier-ignore`, `eslint-disable*`) are coverage-exempt like blank lines and markers — never wrap them in markers; a region around only a directive is redundant.
  - **Placement guards**: `fork-audit` fails when a marker renders as UI text (a `//` marker inside JSX children), sits inside a multi-line block/JSDoc comment, or splits an expression (`foo /* fork_change end */ === bar`). Use `{/* fork_change start */}` / `{/* fork_change end */}` blocks in JSX children, wrap a changed JSDoc from outside the comment, and keep markers at the end of the line. `--inline-report` lists style candidates only (a trailing marker must stay on the same line after Prettier; never restructure code to convert a block); stories, tests, docs, and configs stay exempt.
  - **Marker family in Kilo-owned paths**: `[FAMILY]` (error) — in a Kilo-owned path (a path part starting with `kilo-` or containing `kilocode`, outside `kilo-vscode`/`kilo-ui`), a `kilocode_change` marker the fork added, or a new file's `kilocode_change - new file` header, fails the audit; use `fork_change`. `kilocode_change` markers present at the merge-base stay as they are, also when moved.
  - Reports uncovered blocks, unbalanced markers, and layer violations; exits with code 1 on any finding, code 0 when clean.
