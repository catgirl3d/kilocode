import { describe, expect, spyOn, test } from "bun:test"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Effect } from "effect"
import { Auth } from "../../../src/auth"
import * as ManagedPermission from "../../../src/kilocode/permission/managed-context"
import * as Visibility from "../../../src/kilocode/session/visibility"
import { SessionID } from "../../../src/session/schema"
import { Storage } from "../../../src/storage/storage"
import { TestConfig } from "../../fixture/config"

const config = TestConfig.make()
const auth = Auth.Service.of({
  get: () => Effect.succeed(undefined),
  all: () => Effect.succeed({}),
  set: () => Effect.void,
  remove: () => Effect.void,
})

const org = "00000000-0000-4000-8000-000000000001"

// Storage fake mirroring the real JSON round-trip: a record written with an undefined
// organization reads back as `{}`, exactly like observe() leaves it.
function memory(failWrite = false) {
  const data = new Map<string, unknown>()
  const slot = (key: string[]) => key.join("\0")
  const stored = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown
  const missing = (key: string[]) => new Storage.NotFoundError({ message: `Resource not found: ${slot(key)}` })
  const storage: Storage.Interface = {
    read: <T>(key: string[]) =>
      data.has(slot(key)) ? Effect.succeed(data.get(slot(key)) as T) : Effect.fail(missing(key)),
    write: <T>(key: string[], value: T) =>
      failWrite
        ? Effect.fail(new FSUtil.FileSystemError({ method: "write" }))
        : Effect.sync(() => {
            data.set(slot(key), stored(value))
          }),
    remove: (key: string[]) =>
      Effect.sync(() => {
        data.delete(slot(key))
      }),
    update: <T>(key: string[], fn: (draft: T) => void) => {
      const current = data.get(slot(key))
      if (current === undefined) return Effect.fail(missing(key))
      fn(current as T)
      data.set(slot(key), stored(current))
      return Effect.succeed(current as T)
    },
    list: () => Effect.succeed([...data.keys()].map((entry) => entry.split("\0"))),
  }
  return storage
}

async function verdict(storage: Storage.Interface, capture: string | null, id: SessionID) {
  const spy = spyOn(ManagedPermission, "sessionOrganization").mockReturnValue(Effect.succeed(capture))
  try {
    return await Effect.runPromise(Visibility.forSessions([id], storage, auth, config))
  } finally {
    spy.mockRestore()
  }
}

describe("SessionVisibility.forSessions", () => {
  test("treats a missing record as visible for a personal account", async () => {
    const id = SessionID.make("ses_visibility_missing_personal")
    expect(await verdict(memory(), null, id)).toEqual({ status: "visible" })
  })

  test("keeps a missing record unavailable for an organization account", async () => {
    const id = SessionID.make("ses_visibility_missing_org")
    expect(await verdict(memory(), org, id)).toEqual({ status: "unavailable" })
  })

  test("keeps an existing record without an organization unavailable", async () => {
    const id = SessionID.make("ses_visibility_mixed")
    const storage = memory()
    await Effect.runPromise(Visibility.remember(storage, id, undefined))
    expect(await verdict(storage, null, id)).toEqual({ status: "unavailable" })
  })

  test("keeps an uncertain id unavailable", async () => {
    const id = SessionID.make("ses_visibility_uncertain")
    const storage = memory(true)
    await Effect.runPromise(Visibility.remember(storage, id, null))
    expect(await verdict(storage, null, id)).toEqual({ status: "unavailable" })
  })
})
