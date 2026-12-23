import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import path from "path"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { Skill } from "../../src/skill"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const skills = AppNodeBuilder.build(Skill.node, [
  [RuntimeFlags.node, RuntimeFlags.layer({ disableExternalSkills: false, disableClaudeCodeSkills: false })],
])
const it = testEffect(Layer.mergeAll(skills, AppNodeBuilder.build(CrossSpawnSpawner.node)))

const write = Effect.fnUntraced(function* (name: string, dir: string) {
  const root = (yield* TestInstance).directory
  const file = path.join(root, ...dir.split("/"), "SKILL.md")
  yield* Effect.promise(() => Bun.write(file, `---\nname: ${name}\ndescription: Copy in ${dir}.\n---\n\n# ${name}\n`))
  return file
})

it.instance(
  "uses the same copy of a duplicate skill whatever order the files are found in",
  () =>
    Effect.gen(function* () {
      // The search finds shallow folders before deep ones, so the two pairs are found in opposite path order.
      const early = yield* write("early", ".claude/skills/a/b/c/d/early")
      const shallow = yield* write("early", ".claude/skills/z")
      const late = yield* write("late", ".claude/skills/a-late")
      const deep = yield* write("late", ".claude/skills/z/b/c/d/late")

      const svc = yield* Skill.Service
      const prompt = Skill.fmt(yield* svc.available(), { verbose: true })
      expect((yield* svc.get("early"))?.location).toBe(shallow)
      expect((yield* svc.get("late"))?.location).toBe(deep)
      for (const file of [shallow, deep]) expect(prompt).toContain(`<location>${file}</location>`)
      for (const file of [early, late]) expect(prompt).not.toContain(file)
    }),
  { git: true },
)

it.instance(
  "keeps the order of the skill folders for a duplicate skill",
  () =>
    Effect.gen(function* () {
      yield* write("shared", ".claude/skills/z")
      const agents = yield* write("shared", ".agents/skills/a")
      const svc = yield* Skill.Service
      expect((yield* svc.get("shared"))?.location).toBe(agents)
    }),
  { git: true },
)
