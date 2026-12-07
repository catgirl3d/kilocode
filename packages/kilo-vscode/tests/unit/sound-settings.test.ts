import { afterAll, describe, expect, it } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import * as path from "node:path"
import * as vscode from "vscode"
import { locate, readSoundSettings, soundTrigger } from "../../src/kilo-provider/sound-settings"
import { readVoicePack } from "../../src/services/attention/voice-pack"

const roots: string[] = []
const assets = path.resolve(import.meta.dir, "../../audio-wav")
const pack = await readVoicePack(assets)

async function folder() {
  const dir = await mkdtemp(path.join(tmpdir(), "kilo-sound-"))
  roots.push(dir)
  return dir
}

function configure(values: Record<string, unknown>) {
  const original = vscode.workspace.getConfiguration
  ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
    () =>
      ({
        get: <T>(key: string, value?: T) => (key in values ? values[key] : value),
        inspect: () => ({}),
        update: async () => {},
      }) as vscode.WorkspaceConfiguration
  return () => {
    ;(vscode.workspace as unknown as { getConfiguration: typeof vscode.workspace.getConfiguration }).getConfiguration =
      original
  }
}

afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })))
})

describe("readSoundSettings", () => {
  it("lists WAV files case-insensitively and sorted, ignoring other entries", async () => {
    const dir = await folder()
    await writeFile(path.join(dir, "b.wav"), "")
    await writeFile(path.join(dir, "A.WAV"), "")
    await writeFile(path.join(dir, "notes.txt"), "")
    await mkdir(path.join(dir, "folder.wav"))
    const restore = configure({ soundDirectory: dir, soundMap: { done: "A.WAV" } })
    const settings = await readSoundSettings(assets)
    restore()
    expect(settings).toEqual({ directory: dir, map: { done: "A.WAV" }, files: ["A.WAV", "b.wav"], pack })
  })

  it("returns an empty file list for a missing folder", async () => {
    const dir = path.join(await folder(), "missing")
    const restore = configure({ soundDirectory: dir, soundMap: {} })
    const settings = await readSoundSettings(assets)
    restore()
    expect(settings).toEqual({ directory: dir, map: {}, files: [], pack })
  })

  it("offers every packaged pull request voice variant", () => {
    expect(pack.prCreated).toEqual([
      "voice_pack/voice/24a_pull_request_created.wav",
      "voice_pack/voice/24b_pull_request_submitted_for_review.wav",
      "voice_pack/voice/24c_pull_request_transmitted.wav",
    ])
  })
})

describe("soundTrigger", () => {
  it("accepts known keys and rejects unknown ones", () => {
    expect(soundTrigger("buildSuccess")).toBe("buildSuccess")
    expect(soundTrigger("unknown")).toBeUndefined()
  })
})

describe("locate", () => {
  const voice = "voice_pack/voice/01_task_complete.wav"

  it("resolves a bundled pack file against the bundled sound root", () => {
    const root = path.resolve("/bundled")
    const file = path.resolve(root, voice)
    const sound = { directory: "", map: {}, files: [], pack }
    expect(locate(voice, sound, (value) => value === file, root)).toBe(file)
  })

  it("resolves a folder file against the sound folder", () => {
    const dir = path.resolve("/folder")
    const file = path.resolve(dir, "a.wav")
    const sound = { directory: dir, map: {}, files: ["a.wav"], pack }
    expect(locate("a.wav", sound, (value) => value === file, path.resolve("/bundled"))).toBe(file)
  })

  it("refuses values the sound list does not offer without checking the disk", () => {
    const dir = path.resolve("/folder")
    const sound = { directory: dir, map: {}, files: ["a.wav"], pack }
    const calls: string[] = []
    const exists = (file: string) => {
      calls.push(file)
      return true
    }
    expect(locate("../secret.wav", sound, exists, path.resolve("/bundled"))).toBeUndefined()
    expect(locate(path.resolve("/etc/secret.wav"), sound, exists, path.resolve("/bundled"))).toBeUndefined()
    expect(calls).toEqual([])
  })

  it("returns undefined for an offered file that is missing on disk", () => {
    const sound = { directory: path.resolve("/folder"), map: {}, files: ["a.wav"], pack }
    expect(locate("a.wav", sound, () => false, path.resolve("/bundled"))).toBeUndefined()
    expect(locate(voice, sound, () => false, path.resolve("/bundled"))).toBeUndefined()
  })
})
