// Deterministic RGBA noise as a base64 PNG. Photon writes RGBA without compressing the noise, so a PNG of
// width x height pixels weighs about 4 * width * height bytes, and the same input always yields the same bytes.
export async function noise(width: number, height: number, alpha: (index: number) => number) {
  const photon = await import("@silvia-odwyer/photon-node")
  const pixels = new Uint8Array(width * height * 4)
  let seed = 1
  for (let index = 0; index < width * height; index++) {
    for (let channel = 0; channel < 3; channel++) {
      // The high byte of a linear congruential generator has the long period; the low byte repeats quickly.
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0
      pixels[index * 4 + channel] = seed >>> 24
    }
    pixels[index * 4 + 3] = alpha(index)
  }
  const image = new photon.PhotonImage(pixels, width, height)
  const data = Buffer.from(image.get_bytes()).toString("base64")
  image.free()
  return data
}
