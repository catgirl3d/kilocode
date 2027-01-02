#!/usr/bin/env node
// kilocode_change - new file
import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"

const require = createRequire(import.meta.url)
const pkg = require.resolve("typescript/package.json")
const version = require(pkg).version
if (version !== "7.1.2") {
  console.error(`tsc7: expected TypeScript 7.1.2, found ${version}`)
  process.exit(1)
}

await import(pathToFileURL(path.join(path.dirname(pkg), "lib", "tsc.js")).href)
