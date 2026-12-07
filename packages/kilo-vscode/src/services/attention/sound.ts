import * as fs from "fs"
import * as path from "path"
import type { TuiAttentionSoundName } from "@kilocode/plugin/tui"
import { exec } from "../../util/process"

export const CustomSoundIDs = [
  "alert-01",
  "alert-02",
  "alert-03",
  "alert-04",
  "alert-05",
  "alert-06",
  "alert-07",
  "alert-08",
  "alert-09",
  "alert-10",
  "bip-bop-01",
  "bip-bop-02",
  "bip-bop-03",
  "bip-bop-04",
  "bip-bop-05",
  "bip-bop-06",
  "bip-bop-07",
  "bip-bop-08",
  "bip-bop-09",
  "bip-bop-10",
  "staplebops-01",
  "staplebops-02",
  "staplebops-03",
  "staplebops-04",
  "staplebops-05",
  "staplebops-06",
  "staplebops-07",
  "nope-01",
  "nope-02",
  "nope-03",
  "nope-04",
  "nope-05",
  "nope-06",
  "nope-07",
  "nope-08",
  "nope-09",
  "nope-10",
  "nope-11",
  "nope-12",
  "yup-01",
  "yup-02",
  "yup-03",
  "yup-04",
  "yup-05",
  "yup-06",
] as const

export type CustomSoundID = (typeof CustomSoundIDs)[number]
export type AttentionSoundID = "default" | "system" | CustomSoundID

const ids = new Set<string>(CustomSoundIDs)
const files: Record<TuiAttentionSoundName, CustomSoundID> = {
  default: "bip-bop-01",
  question: "bip-bop-03",
  permission: "staplebops-06",
  error: "nope-03",
  done: "bip-bop-01",
  subagent_done: "yup-01",
}

const root = path.join(__dirname, "../audio-wav")
export const soundRoot = root // fork_change
let chain = Promise.resolve(false)
let queued = 0
const limit = 3

export function resolveSoundID(value: string | undefined): AttentionSoundID {
  if (value === "system" || value === "default" || (value && ids.has(value))) return value as AttentionSoundID
  return "default"
}

// fork_change start
export async function run(commands: Array<{ cmd: string; args: string[]; env?: NodeJS.ProcessEnv }>, wait = 30_000) {
  // fork_change end
  for (const command of commands) {
    const opts = command.env ? { env: command.env, timeout: wait } : { timeout: wait } // fork_change
    // fork_change start
    const ok = await exec(command.cmd, command.args, opts).then(
      () => true,
      (error) => {
        // fork_change end
        console.debug("[Kilo New] notification sound command failed", { cmd: command.cmd, error })
        return false
      },
    )
    if (ok) return true
  }
  return false
}

function systemCommands(): Array<{ cmd: string; args: string[] }> {
  if (process.platform === "darwin") return [{ cmd: "osascript", args: ["-e", "beep"] }]
  if (process.platform === "linux") {
    return [
      { cmd: "canberra-gtk-play", args: ["-i", "message-new-instant"] },
      { cmd: "paplay", args: ["/usr/share/sounds/freedesktop/stereo/message.oga"] },
    ]
  }
  if (process.platform === "win32") {
    return [
      {
        cmd: "powershell",
        args: ["-NoProfile", "-NonInteractive", "-Command", "[System.Media.SystemSounds]::Exclamation.Play()"],
      },
    ]
  }
  return []
}

function fileCommands(file: string): Array<{ cmd: string; args: string[]; env?: NodeJS.ProcessEnv }> {
  if (process.platform === "darwin") {
    return [
      { cmd: "afplay", args: [file] },
      { cmd: "play", args: [file] },
    ]
  }
  if (process.platform === "linux") {
    return [
      { cmd: "aplay", args: [file] },
      { cmd: "paplay", args: [file] },
      { cmd: "play", args: [file] },
    ]
  }
  if (process.platform === "win32") return sequenceCommands([file]) ?? [] // fork_change
  return []
}

// fork_change start
async function play(file: string) {
  // fork_change end
  if (!fs.existsSync(file)) {
    console.warn("[Kilo New] notification sound is missing", { file })
    return false
  }
  const ok = await run(fileCommands(file))
  if (ok) console.debug("[Kilo New] notification sound played", { file }) // fork_change
  return ok
}

async function perform(name: TuiAttentionSoundName, selected: AttentionSoundID, dir: string) {
  if (selected === "system") return run(systemCommands())
  const file = soundFile(name, selected, dir) // fork_change
  if (!file) return false // fork_change
  return play(file) // fork_change
} // fork_change

// fork_change start
function soundFile(name: TuiAttentionSoundName, selected: AttentionSoundID, dir: string) {
  if (selected === "system") return undefined
  const id = selected === "default" ? files[name] : selected
  const file = path.resolve(dir, `${id}.wav`)
  return file.startsWith(`${path.resolve(dir)}${path.sep}`) ? file : undefined
}
// fork_change end

// fork_change start
function enqueue(task: () => Promise<boolean>) {
  if (queued >= limit) return Promise.resolve(false)
  queued += 1
  const next = chain.catch(() => false).then(task)
  chain = next.finally(() => {
    queued -= 1
  })
  return next
}

export async function playSound(name: TuiAttentionSoundName, selected: AttentionSoundID = "default", dir = root) {
  return enqueue(() => perform(name, selected, dir))
}

// One PowerShell process for the whole sequence avoids an audible startup gap between intro and event.
function sequenceCommands(files: string[], system = false) {
  if (process.platform !== "win32") return undefined
  const tail = system ? "; [System.Media.SystemSounds]::Exclamation.Play()" : ""
  return [
    {
      cmd: "powershell",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$files = $env:KILO_SOUND_PATHS -split '\\|'; foreach ($file in $files) { $sound = [System.Media.SoundPlayer]::new($file); $sound.PlaySync(); $sound.Dispose() }${tail}`,
      ],
      env: { ...process.env, KILO_SOUND_PATHS: files.join("|") },
    },
  ]
}

// A missing intro is dropped so the event still plays; a missing event (the required file) stays silent.
export function prepare(files: string[], required: string, exists: (file: string) => boolean) {
  const available: string[] = []
  const missing: string[] = []
  for (const file of files) {
    if (exists(file)) {
      available.push(file)
      continue
    }
    missing.push(file)
    if (file === required) return { files: [], missing, requiredMissing: true }
  }
  return { files: available, missing, requiredMissing: false }
}

export async function playAll(files: string[], required: string, playFile: (file: string) => Promise<boolean>) {
  let result = false
  for (const file of files) {
    const ok = await playFile(file)
    if (file === required) result = ok
  }
  return result
}

function sequenceFiles(files: string[], required: string) {
  return enqueue(async () => {
    const prepared = prepare(files, required, (file) => fs.existsSync(file))
    for (const file of prepared.missing) {
      console.warn("[Kilo New] notification sound is missing", { file })
    }
    if (prepared.requiredMissing || !prepared.files.length) return false
    const commands = sequenceCommands(prepared.files)
    if (commands) {
      const ok = await run(commands)
      if (ok) console.debug("[Kilo New] notification sounds played", { files: prepared.files })
      return ok
    }
    return playAll(prepared.files, required, play)
  })
}

// The system fallback also stays in one process on Windows, so it does not add a startup gap.
function sequenceSystem(intro: string | undefined) {
  return enqueue(async () => {
    if (!intro) return run(systemCommands())
    if (!fs.existsSync(intro)) {
      console.warn("[Kilo New] notification sound is missing", { file: intro })
      return run(systemCommands())
    }
    const commands = sequenceCommands([intro], true)
    if (commands) return run(commands)
    await play(intro)
    return run(systemCommands())
  })
}

export async function playFileAfter(file: string, intro?: string) {
  return intro ? sequenceFiles([intro, file], file) : enqueue(() => play(file))
}

export async function playSoundAfter(
  name: TuiAttentionSoundName,
  selected: AttentionSoundID = "default",
  intro?: string,
  dir = root,
) {
  if (selected === "system") return sequenceSystem(intro)
  if (!intro) return enqueue(() => perform(name, selected, dir))
  const file = soundFile(name, selected, dir)
  if (!file) return enqueue(() => perform(name, selected, dir))
  return sequenceFiles([intro, file], file)
}
// fork_change end
