// fork_change - new file
import fs from "fs/promises"
import path from "path"
import { Filesystem } from "../util/filesystem"

// TypeScript 7 ships its native compiler in a platform package next to `typescript`.
// Spawning that binary directly avoids the Node wrapper behind node_modules/.bin/tsc.
export namespace TsNative {
  const binary = path.join(
    "@typescript",
    `typescript-${process.platform}-${process.arch}`,
    "lib",
    process.platform === "win32" ? "tsc.exe" : "tsc",
  )

  export async function resolve(root: string): Promise<string | undefined> {
    const manifest = await find(root, path.join("typescript", "package.json"))
    if (!manifest) return undefined
    const pkg = await Filesystem.readJson<{ version?: string }>(manifest)
    if (!(Number.parseInt(pkg.version ?? "", 10) >= 7)) return undefined
    // Isolated stores link `typescript` and keep the platform package beside its real directory.
    return find(path.dirname(await fs.realpath(manifest)), binary)
  }

  async function find(start: string, file: string): Promise<string | undefined> {
    const target = path.join(start, "node_modules", file)
    if (await Filesystem.exists(target)) return target
    const parent = path.dirname(start)
    if (parent === start) return undefined
    return find(parent, file)
  }
}
