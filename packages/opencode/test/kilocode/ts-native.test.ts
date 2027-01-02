import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { TsCheck } from "../../src/kilocode/ts-check"
import { TsNative } from "../../src/kilocode/ts-native"
import { tmpdir } from "../fixture/fixture"
import { binary, install, platform } from "./fixture/typescript7"

async function put(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
}

describe("TsNative.resolve", () => {
  test("finds a runnable TypeScript 7 binary from a nested package", async () => {
    await using tmp = await tmpdir()
    await install(tmp.path)
    const bin = await TsNative.resolve(path.join(tmp.path, "packages", "app"))
    expect(bin).toBe(path.join(await fs.realpath(tmp.path), "node_modules", "@typescript", platform, "lib", binary))
    const proc = Bun.spawn([bin!, "--version"], { stdout: "pipe", windowsHide: true })
    expect(await new Response(proc.stdout).text()).toContain("Version 7.")
    expect(await proc.exited).toBe(0)
  })

  test("finds the platform package beside a linked typescript package", async () => {
    await using tmp = await tmpdir()
    const store = path.join(tmp.path, "store", "typescript@7.0.0", "node_modules")
    await put(path.join(store, "typescript", "package.json"), JSON.stringify({ version: "7.0.0" }))
    await put(path.join(store, "@typescript", platform, "lib", binary), "")
    await fs.mkdir(path.join(tmp.path, "node_modules"), { recursive: true })
    await fs.symlink(path.join(store, "typescript"), path.join(tmp.path, "node_modules", "typescript"), "junction")
    expect(await TsNative.resolve(tmp.path)).toBe(
      path.join(await fs.realpath(store), "@typescript", platform, "lib", binary),
    )
  })

  test("ignores an older project TypeScript even when a native binary is hoisted", async () => {
    await using tmp = await tmpdir()
    await put(path.join(tmp.path, "node_modules", "typescript", "package.json"), JSON.stringify({ version: "5.8.2" }))
    await put(path.join(tmp.path, "node_modules", "@typescript", platform, "lib", binary), "")
    expect(await TsNative.resolve(tmp.path)).toBeUndefined()
  })
})

test("TsCheck reports diagnostics through the project's TypeScript 7", async () => {
  await using tmp = await tmpdir()
  await install(tmp.path)
  expect(await TsCheck.native_tsgo(tmp.path)).toBe(
    path.join(await fs.realpath(tmp.path), "node_modules", "@typescript", platform, "lib", binary),
  )
  await put(path.join(tmp.path, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }))
  await put(path.join(tmp.path, "broken.ts"), "export const value: string = 1\n")
  const result = await TsCheck.run(tmp.path)
  expect([...(result?.values() ?? [])].flat().map((item) => item.code)).toEqual(["TS2322"])
})

test("finds the native-preview binary under its platform file name", async () => {
  await using tmp = await tmpdir()
  const name = process.platform === "win32" ? "tsgo.exe" : "tsgo"
  const file = path.join(
    tmp.path,
    "node_modules",
    "@typescript",
    `native-preview-${process.platform}-${process.arch}`,
    "lib",
    name,
  )
  await put(file, "")
  expect(await TsCheck.native_tsgo(tmp.path)).toBe(file)
})

describe("native-preview in Bun's store", () => {
  const pkg = `@typescript/native-preview-${process.platform}-${process.arch}`
  const name = process.platform === "win32" ? "tsgo.exe" : "tsgo"

  async function store(dir: string, version: string) {
    const entry = `${pkg.replace("/", "+")}@${version}`
    const file = path.join(dir, "node_modules", ".bun", entry, "node_modules", pkg, "lib", name)
    await put(file, "")
    return file
  }

  test("uses only the version from the lockfile", async () => {
    await using tmp = await tmpdir()
    await store(tmp.path, "7.0.0-dev.1")
    const current = await store(tmp.path, "7.0.0-dev.2")
    await put(path.join(tmp.path, "bun.lock"), `{ "packages": { "${pkg}": ["${pkg}@7.0.0-dev.2", ""] } }`)
    expect(await TsCheck.native_tsgo(tmp.path)).toBe(current)
  })

  test("ignores a leftover of a removed package", async () => {
    await using tmp = await tmpdir()
    await store(tmp.path, "7.0.0-dev.1")
    await put(path.join(tmp.path, "bun.lock"), `{ "packages": {} }`)
    expect(await TsCheck.native_tsgo(tmp.path)).toBeUndefined()
  })

  test("accepts the store entry when there is no text lockfile", async () => {
    await using tmp = await tmpdir()
    const file = await store(tmp.path, "7.0.0-dev.1")
    expect(await TsCheck.native_tsgo(tmp.path)).toBe(file)
  })
})
