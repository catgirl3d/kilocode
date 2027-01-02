import fs from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"

export const platform = `typescript-${process.platform}-${process.arch}`
export const binary = process.platform === "win32" ? "tsc.exe" : "tsc"

// Copies the workspace's real TypeScript 7 instead of linking it, so that removing
// the temporary project can never reach the files of the real installation.
export async function install(dir: string) {
  const wrapper = path.resolve(import.meta.dir, "../../../../../tools/tsc7/package.json")
  const manifest = await fs.realpath(createRequire(wrapper).resolve("typescript/package.json"))
  const source = await fs.realpath(
    path.dirname(createRequire(manifest).resolve(`@typescript/${platform}/package.json`)),
  )
  await fs.mkdir(path.join(dir, "node_modules", "typescript"), { recursive: true })
  await fs.copyFile(manifest, path.join(dir, "node_modules", "typescript", "package.json"))
  await fs.cp(source, path.join(dir, "node_modules", "@typescript", platform), { recursive: true })
}
