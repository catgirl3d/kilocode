import { describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect } from "effect"
import { Config } from "@/config/config"
import { Image } from "@/image/image"
import { KiloGeneratedFile } from "@/kilocode/session/generated-file"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { TestConfig } from "../../fixture/config"
import { testEffect } from "../../lib/effect"
import { noise } from "../fixture/noise-image"

const KiB = 1024
const MiB = 1024 * KiB
// Base64 size from which a PNG is heavy, as in OpenCode v2.
const HEAVY = 384 * KiB

const it = testEffect(LayerNode.compile(Image.node, [[Config.node, TestConfig.layer()]]))
const noResize = testEffect(
  LayerNode.compile(Image.node, [
    [Config.node, TestConfig.layer({ get: () => Effect.succeed({ attachment: { image: { auto_resize: false } } }) })],
  ]),
)

const opaque = () => 255
// Transparent 20x20 squares in the four corners of a 500x500 image: 1600 of 250000 pixels, under 1%.
const corners = (index: number) => {
  const x = index % 500
  const y = Math.floor(index / 500)
  return (x < 20 || x >= 480) && (y < 20 || y >= 480) ? 0 : 255
}
// The left fifth of an image that is width pixels wide is see-through.
const leftFifth = (width: number) => (index: number) => (index % width < width / 5 ? 0 : 255)

function part(mime: string, data: string) {
  return {
    id: PartID.ascending(),
    messageID: MessageID.ascending(),
    sessionID: SessionID.make("ses_test"),
    type: "file" as const,
    mime,
    url: `data:${mime};base64,${data}`,
  }
}

const base64 = (url: string) => url.slice(url.indexOf(";base64,") + ";base64,".length)

async function decode(data: string) {
  const photon = await import("@silvia-odwyer/photon-node")
  const image = photon.PhotonImage.new_from_byteslice(Buffer.from(data, "base64"))
  const size = { width: image.get_width(), height: image.get_height() }
  image.free()
  return size
}

async function encode(data: string, quality: number) {
  const photon = await import("@silvia-odwyer/photon-node")
  const image = photon.PhotonImage.new_from_byteslice(Buffer.from(data, "base64"))
  const jpeg = Buffer.from(image.get_bytes_jpeg(quality)).toString("base64")
  image.free()
  return jpeg
}

describe("KiloImageFormat through Image.normalize", () => {
  it.effect("re-encodes a heavy opaque PNG as a JPEG of the same size", () =>
    Effect.gen(function* () {
      const data = yield* Effect.promise(() => noise(500, 500, opaque))
      expect(data.length).toBeGreaterThan(HEAVY)
      expect(data.length).toBeLessThan(5 * MiB)
      const image = yield* Image.Service
      const result = yield* image.normalize(part("image/png", data))

      expect(result.mime).toBe("image/jpeg")
      expect(result.url.startsWith("data:image/jpeg;base64,")).toBe(true)
      expect(base64(result.url).length).toBeLessThan(data.length)
      expect(yield* Effect.promise(() => decode(base64(result.url)))).toEqual({ width: 500, height: 500 })
    }),
  )

  it.effect("keeps a PNG just below 384 KiB as it is", () =>
    Effect.gen(function* () {
      const data = yield* Effect.promise(() => noise(271, 271, opaque))
      expect(data.length).toBeLessThan(HEAVY)
      const input = part("image/png", data)
      const image = yield* Image.Service

      expect(yield* image.normalize(input)).toEqual(input)
    }),
  )

  it.effect("re-encodes a PNG just above 384 KiB", () =>
    Effect.gen(function* () {
      const data = yield* Effect.promise(() => noise(272, 272, opaque))
      expect(data.length).toBeGreaterThan(HEAVY)
      const image = yield* Image.Service
      const result = yield* image.normalize(part("image/png", data))

      expect(result.mime).toBe("image/jpeg")
      expect(base64(result.url).length).toBeLessThan(data.length)
    }),
  )

  it.effect("keeps a heavy PNG whose left fifth is see-through as it is", () =>
    Effect.gen(function* () {
      const data = yield* Effect.promise(() => noise(500, 500, leftFifth(500)))
      expect(data.length).toBeGreaterThan(HEAVY)
      expect(data.length).toBeLessThan(5 * MiB)
      const input = part("image/png", data)
      const image = yield* Image.Service

      expect(yield* image.normalize(input)).toEqual(input)
    }),
  )

  it.effect("re-encodes a heavy PNG whose only see-through pixels are the corners", () =>
    Effect.gen(function* () {
      const data = yield* Effect.promise(() => noise(500, 500, corners))
      expect(data.length).toBeGreaterThan(HEAVY)
      expect(data.length).toBeLessThan(5 * MiB)
      const image = yield* Image.Service
      const result = yield* image.normalize(part("image/png", data))

      expect(result.mime).toBe("image/jpeg")
      expect(base64(result.url).length).toBeLessThan(data.length)
    }),
  )

  it.effect("keeps a heavy JPEG as it is", () =>
    Effect.gen(function* () {
      const png = yield* Effect.promise(() => noise(500, 500, opaque))
      const data = yield* Effect.promise(() => encode(png, 100))
      expect(data.length).toBeGreaterThan(HEAVY)
      expect(data.length).toBeLessThan(5 * MiB)
      const input = part("image/jpeg", data)
      const image = yield* Image.Service

      expect(yield* image.normalize(input)).toEqual(input)
    }),
  )

  noResize.effect("keeps a heavy PNG without failing when auto_resize is off", () =>
    Effect.gen(function* () {
      const data = yield* Effect.promise(() => noise(500, 500, opaque))
      expect(data.length).toBeGreaterThan(HEAVY)
      const input = part("image/png", data)
      const image = yield* Image.Service

      expect(yield* image.normalize(input)).toEqual(input)
    }),
  )

  it.effect("re-encodes an opaque PNG wider than the limit as a JPEG of 2000 pixels", () =>
    Effect.gen(function* () {
      const data = yield* Effect.promise(() => noise(2400, 300, opaque))
      expect(data.length).toBeGreaterThan(HEAVY)
      expect(data.length).toBeLessThan(5 * MiB)
      const image = yield* Image.Service
      const result = yield* image.normalize(part("image/png", data))

      expect(result.mime).toBe("image/jpeg")
      expect(yield* Effect.promise(() => decode(base64(result.url)))).toEqual({ width: 2000, height: 250 })
    }),
  )

  it.effect("keeps a transparent PNG wider than the limit as a PNG of 2000 pixels", () =>
    Effect.gen(function* () {
      const data = yield* Effect.promise(() => noise(2400, 300, leftFifth(2400)))
      expect(data.length).toBeGreaterThan(HEAVY)
      expect(data.length).toBeLessThan(5 * MiB)
      const image = yield* Image.Service
      const result = yield* image.normalize(part("image/png", data))

      expect(result.mime).toBe("image/png")
      expect(yield* Effect.promise(() => decode(base64(result.url)))).toEqual({ width: 2000, height: 250 })
    }),
  )

  it.effect("keeps a model-generated heavy PNG at its original url", () =>
    Effect.gen(function* () {
      const data = yield* Effect.promise(() => noise(500, 500, opaque))
      expect(data.length).toBeGreaterThan(HEAVY)
      expect(data.length).toBeLessThan(5 * MiB)
      const url = `data:image/png;base64,${data}`
      const parts = yield* KiloGeneratedFile.store({
        metadata: KiloGeneratedFile.write(undefined, [{ mime: "image/png", url }]),
        sessionID: SessionID.descending(),
        messageID: MessageID.ascending(),
        id: () => PartID.ascending(),
        image: yield* Image.Service,
        config: {},
      })

      expect(parts).toMatchObject([{ type: "file", url }])
    }),
  )
})
