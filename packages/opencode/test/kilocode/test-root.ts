import fs from "fs"
import os from "os"
import path from "path"

/** Isolated root every test process redirects its XDG paths into. */
const base = process.platform === "win32" ? fs.realpathSync(os.tmpdir()) : os.tmpdir()
export const root = path.join(base, "opencode-test-data-" + process.pid)

/** True when `target` resolves inside the isolated test root. */
export function inside(target: string): boolean {
  const rel = path.relative(root, path.resolve(target))
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel))
}
