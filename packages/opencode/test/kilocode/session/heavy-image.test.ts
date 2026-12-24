import path from "path"
import fs from "fs/promises"
import { pathToFileURL } from "url"
import { afterAll, expect, setDefaultTimeout, test } from "bun:test"
import { Effect } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import * as Log from "@opencode-ai/core/util/log"
import { Session } from "../../../src/session/session"
import { SessionPrompt } from "../../../src/session/prompt"
import { MessageV2 } from "../../../src/session/message-v2"
import {
  disposeTestRuntime,
  provideInstance,
  provideTestInstance,
  testInstanceStoreLayer,
  tmpdir,
} from "../../fixture/fixture"
import { testProviderConfig } from "../../lib/test-provider"
import { noise } from "../fixture/noise-image"

Log.init({ print: false })
setDefaultTimeout(15_000)

// One graph for session storage and prompting, so both read and write the same database.
const layer = LayerNode.compile(LayerNode.group([Session.node, SessionPrompt.node, SessionProjector.node]))

afterAll(async () => {
  await disposeTestRuntime()
})

const base64 = (url: string) => url.slice(url.indexOf(";base64,") + ";base64,".length)

// Parts of the user message as they are stored after the prompt has been admitted.
async function stored(directory: string, parts: SessionPrompt.PromptInput["parts"]) {
  return provideTestInstance({
    directory,
    fn: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const prompt = yield* SessionPrompt.Service
          const session = yield* sessions.create({})
          yield* prompt.prompt({ sessionID: session.id, agent: "code", noReply: true, parts })
          const messages = yield* sessions.messages({ sessionID: session.id })
          return messages.flatMap((msg) => msg.parts)
        }).pipe(
          Effect.provide(layer),
          provideInstance(directory),
          Effect.provide(testInstanceStoreLayer),
          Effect.scoped,
        ),
      ),
  })
}

test("re-encodes a heavy pasted image before it is stored", async () => {
  await using tmp = await tmpdir({ git: true, config: testProviderConfig("http://127.0.0.1:1/v1") })
  const data = await noise(500, 500, () => 255)

  const parts = await stored(tmp.path, [
    { type: "file", mime: "image/png", url: `data:image/png;base64,${data}`, filename: "shot.png" },
  ])
  const image = parts.find((part): part is MessageV2.FilePart => part.type === "file")

  expect(image).toBeDefined()
  expect(image?.mime).toBe("image/jpeg")
  expect(base64(image?.url ?? "").length).toBeLessThan(data.length)
})

test("keeps a heavy image mentioned with @file after the text of its own mention", async () => {
  await using tmp = await tmpdir({ git: true, config: testProviderConfig("http://127.0.0.1:1/v1") })
  const file = path.join(tmp.path, "shot.png")
  const data = await noise(500, 500, () => 255)
  await fs.writeFile(file, Buffer.from(data, "base64"))

  // The VS Code extension sends an @file mention as a text/plain file:// reference.
  const parts = await stored(tmp.path, [
    { type: "text", text: "see the screenshot" },
    { type: "file", mime: "text/plain", url: pathToFileURL(file).href, filename: "shot.png" },
  ])
  const mention = parts.findIndex((part) => part.type === "text" && part.text.startsWith("Called the Read tool"))
  const image = parts.findIndex((part): part is MessageV2.FilePart => part.type === "file")
  const picture = parts.find((part): part is MessageV2.FilePart => part.type === "file")

  expect(mention).toBeGreaterThanOrEqual(0)
  expect(image).toBeGreaterThan(mention)
  expect(picture).toBeDefined()
  expect(picture?.mime).toBe("image/jpeg")
  expect(base64(picture?.url ?? "").length).toBeLessThan(data.length)
})

test("re-encodes a heavy image attached by path", async () => {
  await using tmp = await tmpdir({ git: true, config: testProviderConfig("http://127.0.0.1:1/v1") })
  const file = path.join(tmp.path, "shot.png")
  const data = await noise(500, 500, () => 255)
  await fs.writeFile(file, Buffer.from(data, "base64"))

  const parts = await stored(tmp.path, [
    { type: "file", mime: "image/png", url: pathToFileURL(file).href, filename: "shot.png" },
  ])
  const image = parts.find((part): part is MessageV2.FilePart => part.type === "file")

  expect(image).toBeDefined()
  expect(image?.mime).toBe("image/jpeg")
  expect(base64(image?.url ?? "").length).toBeLessThan(data.length)
})

test("keeps the message when an image mentioned with @file is broken", async () => {
  await using tmp = await tmpdir({ git: true, config: testProviderConfig("http://127.0.0.1:1/v1") })
  const file = path.join(tmp.path, "broken.png")
  // The PNG signature, then a body that is not a valid PNG. The read tool sniffs image/png from the signature alone.
  const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0x41)])
  await fs.writeFile(file, bytes)

  const parts = await stored(tmp.path, [
    { type: "text", text: "see the screenshot" },
    { type: "file", mime: "text/plain", url: pathToFileURL(file).href, filename: "broken.png" },
  ])
  const image = parts.find((part): part is MessageV2.FilePart => part.type === "file")

  expect(parts.some((part) => part.type === "text" && part.text === "see the screenshot")).toBe(true)
  expect(image?.mime).toBe("image/png")
  expect(image?.url).toBe(`data:image/png;base64,${bytes.toString("base64")}`)
})
