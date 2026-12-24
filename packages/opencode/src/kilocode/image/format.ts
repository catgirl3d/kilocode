// fork_change - new file
export namespace KiloImageFormat {
  /** A PNG up to this base64 size stays as it is. This and the rules below are those of OpenCode v2. */
  const PNG = 384 * 1024
  /** For icons JPEG saves nothing. */
  const SMALL = 256 * 256

  type Raster = { get_width(): number; get_height(): number; get_raw_pixels(): Uint8Array }

  /** Whether an image is a PNG too heavy to send as it is. `bytes` is its base64 size. */
  export function heavy(mime: string, bytes: number) {
    return mime === "image/png" && bytes > PNG
  }

  /** Whether an image should stay PNG: it is tiny, or JPEG would lose its transparent background. */
  export function lossless(mime: string, image: Raster) {
    const width = image.get_width()
    const height = image.get_height()
    if (width * height <= SMALL) return true
    if (mime === "image/jpeg") return false
    return transparent(image.get_raw_pixels(), width, height)
  }

  /** Samples an evenly spaced grid of up to 64x64 pixels and tells whether more than 5% of them are see-through. */
  function transparent(pixels: Uint8Array, width: number, height: number) {
    const columns = Math.min(64, width)
    const rows = Math.min(64, height)
    let count = 0
    for (let row = 0; row < rows; row++) {
      const y = Math.floor(((row + 0.5) * height) / rows)
      for (let column = 0; column < columns; column++) {
        const x = Math.floor(((column + 0.5) * width) / columns)
        if (pixels[(y * width + x) * 4 + 3] < 250) count++
      }
    }
    return count / (columns * rows) > 0.05
  }
}
