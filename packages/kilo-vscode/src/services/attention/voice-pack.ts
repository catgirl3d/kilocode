// fork_change - new file
import { readdir } from "node:fs/promises"
import * as path from "node:path"
import { SoundTriggers, type SoundTrigger } from "./audio-hooks"

const root = "voice_pack"

/** Voice files are grouped by the two-digit slot at the start of their name. */
const slots: Record<SoundTrigger, string[]> = {
  done: ["01"],
  subagent_done: ["22"],
  subagent_error: ["23"],
  question: ["06"],
  permission: ["07"],
  error: ["17"],
  buildSuccess: ["02"],
  buildFailure: ["03"],
  testSuccess: ["04"],
  testFailure: ["05"],
  typecheckSuccess: ["18"],
  typecheckFailure: ["08", "19"],
  deployStart: ["09"],
  deployComplete: ["10"],
  commit: ["11"],
  prCreated: ["24"],
  backgroundDone: ["16"],
  backgroundFailed: ["20"],
  compaction: ["21"],
  intro: [],
}

async function wavs(dir: string) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".wav"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
}

/** Reads the packaged voice pack, so deleting or adding a WAV updates the list without code changes. */
export async function readVoicePack(dir: string): Promise<Record<SoundTrigger, string[]>> {
  const voice = await wavs(path.join(dir, root, "voice"))
  const intro = await wavs(path.join(dir, root, "intro"))
  const pack = {} as Record<SoundTrigger, string[]>
  for (const trigger of SoundTriggers) {
    if (trigger === "intro") {
      pack.intro = intro.map((name) => `${root}/intro/${name}`)
      continue
    }
    const prefixes = slots[trigger]
    pack[trigger] = voice
      .filter((name) => prefixes.some((prefix) => name.startsWith(prefix)))
      .map((name) => `${root}/voice/${name}`)
  }
  return pack
}
