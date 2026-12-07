// fork_change - new file
import * as vscode from "vscode"
import * as fs from "node:fs"
import { readdir } from "node:fs/promises"
import { SoundTriggers, pick, type SoundTrigger } from "../services/attention/audio-hooks"
import { playFileAfter, soundRoot } from "../services/attention/sound"
import { cue } from "../services/attention/service"
import { readVoicePack } from "../services/attention/voice-pack" // fork_change

function config() {
  return vscode.workspace.getConfiguration("kilo-code.new.attention")
}

export async function readSoundSettings(root = soundRoot) {
  const attention = config()
  const directory = attention.get<string>("soundDirectory", "") ?? ""
  const stored = attention.get<Record<string, string>>("soundMap", {}) ?? {}
  const map = typeof stored === "object" ? stored : {}
  const entries = directory
    ? await readdir(directory, { withFileTypes: true }).catch((err) => {
        console.debug("[Kilo New] could not read the sound folder", { directory, err })
        return []
      })
    : []
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".wav"))
    .map((entry) => entry.name)
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b))
  return { directory, map, files, pack: await readVoicePack(root) } // fork_change
}

export async function pickSoundDirectory() {
  const uris = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: "Select sound folder",
  })
  const uri = uris?.[0]
  if (!uri) return
  await config().update("soundDirectory", uri.fsPath, vscode.ConfigurationTarget.Global)
}

export function soundTrigger(value: string): SoundTrigger | undefined {
  return (SoundTriggers as readonly string[]).includes(value) ? (value as SoundTrigger) : undefined
}

/** Plays what the trigger would play, including the intro, while ignoring enabled and source switches. */
export function testSoundTrigger(trigger: SoundTrigger) {
  cue(trigger, "agent", { force: true })
}

/** Resolves a file the sound list offers; anything the list does not offer is refused. */
export function locate(
  value: string,
  sound: Awaited<ReturnType<typeof readSoundSettings>>,
  exists: (file: string) => boolean,
  root = soundRoot,
) {
  const offered =
    sound.files.includes(value) ||
    Object.values(sound.pack).flat().includes(value) ||
    Object.values(sound.map).includes(value)
  if (!offered) return undefined
  const picked = pick(sound.directory, root, value, exists)
  return picked.found ? picked.file : undefined
}

/** Plays one listed file on its own, without the intro, ignoring the enabled and source switches. */
export async function previewSoundFile(value: string) {
  const file = locate(value, await readSoundSettings(), (file) => fs.existsSync(file))
  if (!file) return
  await playFileAfter(file)
}
