import { expect, test } from "bun:test"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"

const wrapper = path.resolve(import.meta.dir, "../../../../tools/tsc7/tsc7.mjs")

test("tsc7 wrapper reports TypeScript 7.1.2", async () => {
  const proc = Bun.spawn([process.execPath, wrapper, "--version"], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  })
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  expect(code).toBe(0)
  expect(out + err).toContain("Version 7.1.2")
})

test("tsc7 wrapper propagates diagnostics and exit code", async () => {
  await using tmp = await tmpdir()
  const config = path.join(tmp.path, "tsconfig.json")
  const file = path.join(tmp.path, "broken.ts")
  await Bun.write(config, JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }))
  await Bun.write(file, "const value: string = 1\n")

  const proc = Bun.spawn([process.execPath, wrapper, "--project", config], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  })
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  expect(code).toBe(2)
  expect(out + err).toContain("error TS2322")
})
