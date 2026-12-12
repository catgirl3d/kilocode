import { describe, expect, test } from "bun:test"
import { mkdtemp, readdir, rm, symlink, writeFile } from "fs/promises"
import os from "os"
import path from "path"
import { parseJson, parseOps, typedSchema } from "../src/capture/capture"
import { Memory } from "../src/memory"
import { MemoryMarkdown } from "../src/storage/markdown"
import { MemoryPaths } from "../src/storage/paths"
import { MemoryRecall } from "../src/recall/recall"

async function tmp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-memory-"))
  return {
    dir,
    root: path.join(dir, "memory"),
    async done() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

describe("memory facade", () => {
  test("enables, writes, indexes, and recalls project memory", async () => {
    const t = await tmp()
    try {
      const enabled = await Memory.enable({ root: t.root })
      const status = await Memory.status({ root: t.root })

      expect(enabled.state.enabled).toBe(true)
      expect(status.exists.state).toBe(true)
      expect(status.exists.index).toBe(true)

      await Memory.remember({
        root: t.root,
        file: "environment.md",
        section: "Commands",
        text: "Run CLI tests from packages/opencode.",
      })

      const ctx = await Memory.context({ root: t.root, record: false })
      const recall = await Memory.recall({ root: t.root, query: "CLI tests packages opencode" })

      expect(ctx.blocks[0]?.text).toContain("packages/opencode")
      expect(recall.result?.block).toContain("packages/opencode")
    } finally {
      await t.done()
    }
  })

  test("keeps Unicode keys and non-English text searchable", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({
        root: t.root,
        key: "設定",
        text: "日本語の設定は packages/kilo-vscode に保存します。",
      })

      const shown = await Memory.show({ root: t.root })
      const recall = await Memory.recall({ root: t.root, query: "日本語 設定 kilo-vscode" })

      expect(shown.sources.project).toContain("設定")
      expect(recall.result?.block).toContain("日本語")
    } finally {
      await t.done()
    }
  })

  test("correct replaces its single matching record and recall returns only the replacement", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({
        root: t.root,
        file: "environment.md",
        section: "Commands",
        key: "build_command",
        text: "Run builds with the old command.",
      })

      const corrected = await Memory.correct({
        root: t.root,
        key: "Build Command",
        text: "Run builds with the new command.",
      })
      const shown = await Memory.show({ root: t.root })
      const recall = await Memory.recall({ root: t.root, query: "build_command" })

      expect(corrected.result.added).toBe(1)
      expect(corrected.result.removed).toBe(1)
      expect(shown.sources.environment).not.toContain("Run builds with the old command.")
      expect(shown.sources.environment).toContain("- build_command :: Run builds with the new command.")
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
      expect(recall.hits).toHaveLength(1)
      expect(recall.hits[0]?.text).toContain("build_command :: Run builds with the new command.")
    } finally {
      await t.done()
    }
  })

  test("correct preserves the matched key when given a qualified alias", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({
        root: t.root,
        file: "environment.md",
        section: "Commands",
        key: "build_command",
        text: "Run builds with the old command.",
      })

      await Memory.correct({
        root: t.root,
        key: "environment.md:Commands:build_command",
        text: "Run builds with the corrected command.",
      })
      const shown = await Memory.show({ root: t.root })
      const recall = await Memory.recall({ root: t.root, query: "build_command" })

      expect(shown.sources.environment).not.toContain("Run builds with the old command.")
      expect(shown.sources.environment).toContain("- build_command :: Run builds with the corrected command.")
      expect(recall.hits).toHaveLength(1)
      expect(recall.hits[0]?.source).toBe("environment.md")
      expect(recall.hits[0]?.text).toBe("build_command :: Run builds with the corrected command.")
    } finally {
      await t.done()
    }
  })

  test("correct removes only the qualified target when its slug matches another key", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({
        root: t.root,
        file: "environment.md",
        section: "Commands",
        key: "build_command",
        text: "Run builds with the old command.",
      })
      await Memory.apply({
        root: t.root,
        ops: [
          {
            action: "add",
            key: "environment.md_commands_build_command",
            text: "Keep this unrelated project record.",
          },
        ],
      })

      await Memory.correct({
        root: t.root,
        key: "environment.md:Commands:build_command",
        text: "Run builds with the corrected command.",
      })
      const shown = await Memory.show({ root: t.root })
      const recall = await Memory.recall({ root: t.root, query: "corrected build command" })

      expect(shown.sources.project).toContain(
        "- environment.md_commands_build_command :: Keep this unrelated project record.",
      )
      expect(shown.sources.environment).not.toContain("Run builds with the old command.")
      expect(shown.sources.environment).toContain("- build_command :: Run builds with the corrected command.")
      expect(
        recall.hits.some(
          (hit) =>
            hit.source === "environment.md" && hit.text === "build_command :: Run builds with the corrected command.",
        ),
      ).toBe(true)
    } finally {
      await t.done()
    }
  })

  test("repeating the same correction leaves sources unchanged", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.correct({ root: t.root, key: "stable_command", text: "Run the stable command." })
      const before = await Memory.show({ root: t.root })

      const repeated = await Memory.correct({ root: t.root, key: "stable_command", text: "Run the stable command." })

      expect(repeated.result.added).toBe(0)
      expect(repeated.result.removed).toBe(0)
      expect(repeated.result.operationCount).toBe(0)
      expect((await Memory.show({ root: t.root })).sources).toEqual(before.sources)
    } finally {
      await t.done()
    }
  })

  test("rejects ambiguous corrections without changing any source", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.apply({
        root: t.root,
        ops: [
          { action: "add", key: "shared_key", text: "Project version." },
          {
            action: "add",
            file: "environment.md",
            section: "Commands",
            key: "shared_key",
            text: "Environment version.",
          },
        ],
      })
      const before = await Memory.show({ root: t.root })

      await expect(Memory.correct({ root: t.root, key: "shared_key", text: "Corrected version." })).rejects.toThrow(
        "project.md:Facts:shared_key, environment.md:Commands:shared_key",
      )

      expect(await Memory.show({ root: t.root })).toEqual(before)
    } finally {
      await t.done()
    }
  })

  test("correct without a target saves a project constraint", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })

      const corrected = await Memory.correct({ root: t.root, key: "new_correction", text: "Add this correction." })
      const shown = await Memory.show({ root: t.root })

      expect(corrected.result.added).toBe(1)
      expect(corrected.result.removed).toBe(0)
      expect(MemoryMarkdown.parse(shown.sources.project)).toContainEqual({
        section: "Constraints",
        key: "new_correction",
        text: "Add this correction.",
      })
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
    } finally {
      await t.done()
    }
  })

  test("correct resolves the record id printed in the startup index", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({
        root: t.root,
        file: "project.md",
        section: "Constraints",
        key: "worktree.update_from_saved_base",
        text: "Update worktrees from the saved base with merge.",
      })
      const built = await Memory.rebuild({ root: t.root })
      const id = built.index.text.match(/record id=(\S+) type=project_constraint/)?.at(1)

      expect(id).toBe("project.md_Constraints_worktree.update_from_saved_base")
      const corrected = await Memory.correct({
        root: t.root,
        key: id,
        text: "Update worktrees from the saved base with rebase.",
      })
      const shown = await Memory.show({ root: t.root })

      expect(corrected.result.added).toBe(1)
      expect(MemoryMarkdown.parse(shown.sources.project)).toEqual([
        {
          section: "Constraints",
          key: "worktree.update_from_saved_base",
          text: "Update worktrees from the saved base with rebase.",
        },
      ])
      expect(shown.sources.project).not.toContain("merge")
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
    } finally {
      await t.done()
    }
  })

  test("correct without a key saves text that starts with a source file name", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })

      const corrected = await Memory.correct({ root: t.root, text: "project.md keeps the release rules." })
      const shown = await Memory.show({ root: t.root })

      expect(corrected.result.added).toBe(1)
      expect(MemoryMarkdown.parse(shown.sources.project)).toContainEqual(
        expect.objectContaining({ section: "Constraints", text: "project.md keeps the release rules." }),
      )
    } finally {
      await t.done()
    }
  })

  test("correct rejects an unknown id-shaped key without changing sources", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({ root: t.root, key: "stable_fact", text: "The project has a stable fact." })
      const before = await Memory.show({ root: t.root })

      await expect(
        Memory.correct({ root: t.root, key: "project.md_Constraints_missing", text: "Should not be saved." }),
      ).rejects.toThrow("no current memory record for id")

      expect((await Memory.show({ root: t.root })).sources).toEqual(before.sources)
    } finally {
      await t.done()
    }
  })

  test("remember with an existing constraint key rewrites it in place", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({
        root: t.root,
        file: "project.md",
        section: "Constraints",
        key: "deploy_rule",
        text: "Deploy from any branch.",
      })

      const saved = await Memory.remember({
        root: t.root,
        key: "deploy_rule",
        text: "Deploy only from the main branch after the release checklist passes.",
      })
      const shown = await Memory.show({ root: t.root })

      expect(saved.result.added).toBe(1)
      expect(saved.result.removed).toBe(1)
      expect(MemoryMarkdown.parse(shown.sources.project)).toEqual([
        {
          section: "Constraints",
          key: "deploy_rule",
          text: "Deploy only from the main branch after the release checklist passes.",
        },
      ])
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
    } finally {
      await t.done()
    }
  })

  test("remember resolves the record id printed in the startup index", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({
        root: t.root,
        file: "project.md",
        section: "Constraints",
        key: "worktree.update_from_saved_base",
        text: "Update worktrees from the saved base with merge.",
      })
      const built = await Memory.rebuild({ root: t.root })
      const id = built.index.text.match(/record id=(\S+) type=project_constraint/)?.at(1)

      expect(id).toBe("project.md_Constraints_worktree.update_from_saved_base")
      const saved = await Memory.remember({
        root: t.root,
        key: id,
        text: "Update worktrees from the saved base with rebase.",
      })
      const shown = await Memory.show({ root: t.root })

      expect(saved.result.added).toBe(1)
      expect(MemoryMarkdown.parse(shown.sources.project)).toEqual([
        {
          section: "Constraints",
          key: "worktree.update_from_saved_base",
          text: "Update worktrees from the saved base with rebase.",
        },
      ])
      expect(shown.sources.project).not.toContain("merge")
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
    } finally {
      await t.done()
    }
  })

  test("moving a legacy correction never overwrites a different constraint with the same key", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.apply({
        root: t.root,
        ops: [
          { action: "add", file: "project.md", section: "Constraints", key: "shared", text: "Existing constraint." },
          { action: "add", file: "corrections.md", section: "Corrections", key: "shared", text: "Old legacy." },
        ],
      })
      const before = await Memory.show({ root: t.root })

      await expect(
        Memory.remember({ root: t.root, key: "corrections.md:Corrections:shared", text: "New." }),
      ).rejects.toThrow("project.md:Constraints:shared")
      const auto = await Memory.apply({
        root: t.root,
        trigger: "turn-close",
        ops: [
          {
            action: "add",
            file: "project.md",
            section: "Facts",
            key: "corrections.md:Corrections:shared",
            text: "New.",
          },
        ],
      })
      const after = await Memory.show({ root: t.root })

      expect(auto.result.added).toBe(0)
      expect(after.sources.project).toBe(before.sources.project)
      expect(after.sources.corrections).toBe(before.sources.corrections)
    } finally {
      await t.done()
    }
  })

  test("remember rejects an unknown id-shaped key without changing sources", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({ root: t.root, key: "stable_fact", text: "The project has a stable fact." })
      const before = await Memory.show({ root: t.root })

      await expect(
        Memory.remember({ root: t.root, key: "project.md_Constraints_missing", text: "Should not be saved." }),
      ).rejects.toThrow("no current memory record for id")

      expect((await Memory.show({ root: t.root })).sources).toEqual(before.sources)
    } finally {
      await t.done()
    }
  })

  test("correct of a legacy corrections.md record moves it to project constraints", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.apply({
        root: t.root,
        ops: [{ action: "add", file: "corrections.md", section: "Corrections", key: "legacy_rule", text: "Old rule." }],
      })

      const corrected = await Memory.correct({ root: t.root, key: "legacy_rule", text: "New rule." })
      const shown = await Memory.show({ root: t.root })
      const recall = await Memory.recall({ root: t.root, query: "legacy_rule" })

      expect(corrected.result.added).toBe(1)
      expect(corrected.result.removed).toBe(1)
      expect(MemoryMarkdown.parse(shown.sources.project)).toContainEqual({
        section: "Constraints",
        key: "legacy_rule",
        text: "New rule.",
      })
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
      expect(recall.hits).toHaveLength(1)
      expect(recall.hits[0]?.source).toBe("project.md")
    } finally {
      await t.done()
    }
  })

  function corrections(...ops: { key: string; value: string }[]) {
    return parseOps(
      parseJson(
        typedSchema,
        JSON.stringify({ operations: ops.map((item) => ({ op: "append_correction", ...item })), skipped: [] }),
      ),
    )
  }

  test("auto append_correction rewrites its exact target in place", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({
        root: t.root,
        file: "project.md",
        section: "Constraints",
        key: "root_tests",
        text: "Run tests from the repo root.",
      })

      const applied = await Memory.apply({
        root: t.root,
        trigger: "turn-close",
        ops: corrections({ key: "root_tests", value: "Run tests from packages/opencode." }),
      })
      const shown = await Memory.show({ root: t.root })

      expect(applied.result.added).toBe(1)
      expect(MemoryMarkdown.parse(shown.sources.project)).toEqual([
        { section: "Constraints", key: "root_tests", text: "Run tests from packages/opencode." },
      ])
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
    } finally {
      await t.done()
    }
  })

  test("auto append_correction without a target saves a project constraint and drops an unknown id", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })

      await Memory.apply({
        root: t.root,
        trigger: "turn-close",
        ops: corrections(
          { key: "fresh_rule", value: "Keep this new rule." },
          { key: "project.md_Constraints_gone", value: "Reference to a record that does not exist." },
        ),
      })
      const shown = await Memory.show({ root: t.root })

      expect(MemoryMarkdown.parse(shown.sources.project)).toEqual([
        { section: "Constraints", key: "fresh_rule", text: "Keep this new rule." },
      ])
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
    } finally {
      await t.done()
    }
  })

  test("auto append_correction moves a legacy corrections.md target to project constraints", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.apply({
        root: t.root,
        ops: [{ action: "add", file: "corrections.md", section: "Corrections", key: "old_rule", text: "Old rule." }],
      })

      await Memory.apply({
        root: t.root,
        trigger: "turn-close",
        ops: corrections({ key: "old_rule", value: "Updated rule." }),
      })
      const shown = await Memory.show({ root: t.root })

      expect(MemoryMarkdown.parse(shown.sources.project)).toEqual([
        { section: "Constraints", key: "old_rule", text: "Updated rule." },
      ])
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
    } finally {
      await t.done()
    }
  })

  test("auto append_correction resolves a long startup index id and drops an ambiguous key", async () => {
    const t = await tmp()
    try {
      const key = "a_rather_long_constraint_key_that_pushes_the_index_id_past_eighty_characters"
      await Memory.enable({ root: t.root })
      await Memory.apply({
        root: t.root,
        ops: [
          { action: "add", file: "project.md", section: "Constraints", key, text: "Old long rule." },
          { action: "add", file: "project.md", section: "Facts", key: "twin", text: "Fact twin." },
          { action: "add", file: "project.md", section: "Constraints", key: "twin", text: "Constraint twin." },
        ],
      })
      const built = await Memory.rebuild({ root: t.root })
      const id = built.index.text.match(/record id=(\S+) type=project_constraint[^\n]*\ntext: a_rather_long/)?.at(1)

      expect(id?.length).toBeGreaterThan(80)
      await Memory.apply({
        root: t.root,
        trigger: "turn-close",
        ops: [
          {
            action: "add",
            file: "corrections.md",
            section: "Corrections",
            key: id ?? "",
            text: "New long rule.",
          },
          ...corrections({ key: "twin", value: "Ambiguous rewrite." }),
        ],
      })
      const shown = await Memory.show({ root: t.root })

      expect(MemoryMarkdown.parse(shown.sources.project)).toEqual([
        { section: "Facts", key: "twin", text: "Fact twin." },
        { section: "Constraints", key, text: "New long rule." },
        { section: "Constraints", key: "twin", text: "Constraint twin." },
      ])
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toHaveLength(0)
    } finally {
      await t.done()
    }
  })

  test("auto reports each dropped write as a conflict skip and names only what it wrote", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.apply({
        root: t.root,
        ops: [
          { action: "add", file: "project.md", section: "Facts", key: "twin", text: "Fact twin." },
          { action: "add", file: "project.md", section: "Constraints", key: "twin", text: "Constraint twin." },
          { action: "add", file: "project.md", section: "Constraints", key: "old_rule", text: "Current rule." },
          { action: "add", file: "corrections.md", section: "Corrections", key: "old_rule", text: "Legacy rule." },
        ],
      })

      const applied = await Memory.apply({
        root: t.root,
        trigger: "turn-close",
        ops: corrections(
          { key: "twin", value: "Ambiguous rewrite." },
          { key: "project.md_Constraints_gone", value: "Reference to a record that does not exist." },
          { key: "corrections.md_Corrections_old_rule", value: "Moved legacy rule." },
          { key: "fresh_rule", value: "Keep this new rule." },
        ),
      })
      const shown = await Memory.show({ root: t.root })
      const skips = applied.result.skipped.map((item) => `${item.reason}: ${item.text}`)

      expect(skips).toHaveLength(3)
      expect(skips.every((item) => item.startsWith("conflict: "))).toBe(true)
      expect(skips[0]).toContain("project.md:Facts:twin")
      expect(skips[0]).toContain("project.md:Constraints:twin")
      expect(skips[1]).toContain("project.md_Constraints_gone")
      expect(skips[2]).toContain("project.md:Constraints:old_rule")
      expect(applied.result.written.map((item) => `${item.file}:${item.section}:${item.key}`)).toEqual([
        "project.md:Constraints:fresh_rule",
      ])
      expect(applied.detail?.sources).toEqual(["project.md:fresh_rule"])
      expect(MemoryMarkdown.parse(shown.sources.corrections)).toEqual([
        { section: "Corrections", key: "old_rule", text: "Legacy rule." },
      ])
    } finally {
      await t.done()
    }
  })

  test("remember with an environment record key names environment.md in its saved detail", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.apply({
        root: t.root,
        ops: [{ action: "add", file: "environment.md", section: "Commands", key: "cli_tests", text: "bun test" }],
      })

      const saved = await Memory.remember({ root: t.root, key: "cli_tests", text: "bun test from packages/opencode" })
      const shown = await Memory.show({ root: t.root })

      expect(MemoryMarkdown.parse(shown.sources.environment)).toContainEqual({
        section: "Commands",
        key: "cli_tests",
        text: "bun test from packages/opencode",
      })
      expect(saved.result.written.map((item) => `${item.file}:${item.section}:${item.key}`)).toEqual([
        "environment.md:Commands:cli_tests",
      ])
      expect(saved.detail?.files).toEqual(["environment.md"])
      expect(saved.detail?.sources).toEqual(["environment.md:cli_tests"])
    } finally {
      await t.done()
    }
  })

  test("keeps the prior record when correction content is rejected", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.remember({ root: t.root, key: "stable_fact", text: "The project has a stable fact." })

      const corrected = await Memory.correct({ root: t.root, key: "stable_fact", text: "I prefer concise answers." })
      const shown = await Memory.show({ root: t.root })

      expect(corrected.result.added).toBe(0)
      expect(corrected.result.removed).toBe(0)
      expect(shown.sources.project).toContain("- stable_fact :: The project has a stable fact.")
      expect(shown.sources.corrections).not.toContain("stable_fact")
    } finally {
      await t.done()
    }
  })

  test("does not expose natural-language recall intent predicates", () => {
    const recall = MemoryRecall as unknown as Record<string, unknown>

    expect("shouldRecall" in recall).toBe(false)
    expect("direct" in recall).toBe(false)
    expect("explicit" in recall).toBe(false)
    expect("continuation" in recall).toBe(false)
  })

  test("rejects current-session digest reads", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await Memory.recordSession({
        root: t.root,
        sessionID: "same-session",
        summary: "Captured deployment checklist for the release.",
        time: Date.UTC(2026, 0, 1, 0, 0),
      })

      const current = await MemoryRecall.search({
        root: t.root,
        query: "deployment checklist",
        mode: "digest",
        sessionID: "same-session",
        currentSessionID: "same-session",
      })
      const prior = await MemoryRecall.search({
        root: t.root,
        query: "deployment checklist",
        mode: "digest",
        sessionID: "same-session",
        currentSessionID: "other-session",
      })

      expect(current).toBeUndefined()
      expect(prior?.block).toContain("deployment checklist")
    } finally {
      await t.done()
    }
  })

  test("recovers corrupted state into a safe disabled state", async () => {
    const t = await tmp()
    try {
      await Memory.enable({ root: t.root })
      await writeFile(MemoryPaths.files(t.root).state, "{", "utf8")

      const status = await Memory.status({ root: t.root })
      const files = await readdir(t.root)

      expect(status.state.enabled).toBe(false)
      expect(files.some((file) => file.startsWith("state.json.bad-"))).toBe(true)
    } finally {
      await t.done()
    }
  })

  test("rejects symlinked memory roots", async () => {
    const t = await tmp()
    try {
      const target = path.join(t.dir, "target")
      const link = path.join(t.dir, "link")
      await Memory.enable({ root: target })
      await symlink(target, link)

      await expect(Memory.enable({ root: link })).rejects.toThrow("memory path rejects symlink")
    } finally {
      await t.done()
    }
  })
})
