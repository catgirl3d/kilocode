import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Window } from "happy-dom"
import { spriteModule } from "../../script/svg-sprite"

const root = path.resolve(import.meta.dir, "../..")
const ui = path.resolve(root, "../ui/src/components")

let win: Window | undefined

function mount() {
  win = new Window({ url: "https://kilo.test" })
  ;(globalThis as { document?: Document }).document = win.document as unknown as Document
  return win.document as unknown as Document
}

function load(file: string) {
  const abs = path.join(ui, file)
  const code = spriteModule(abs, fs.readFileSync(abs, "utf8"))
  return new Function(code.replace("export default", "return"))() as { href(name: string): string }
}

afterEach(async () => {
  delete (globalThis as { document?: Document }).document
  if (win) {
    await win.happyDOM.close()
    win = undefined
  }
})

describe("lazy SVG sprite symbols", () => {
  test("does not inject sprite markup before an icon is requested", () => {
    const doc = mount()
    load("file-icons/sprite.svg")
    expect(doc.querySelectorAll("symbol").length).toBe(0)
    expect(doc.body.querySelector("svg")).toBeNull()
  })

  test("inserts only requested file icon symbols and reuses them", () => {
    const doc = mount()
    const icons = load("file-icons/sprite.svg")

    expect(icons.href("Document")).toBe("#kilo-file-icons-Document")
    expect(icons.href("Document")).toBe("#kilo-file-icons-Document")
    let symbols = doc.querySelectorAll("#kilo-file-icons-sprite symbol")
    expect(symbols.length).toBe(1)
    expect(symbols[0]!.getAttribute("viewBox")).toBe("0 0 24 24")
    expect(symbols[0]!.getAttribute("fill")).toBe("none")
    expect(symbols[0]!.innerHTML).toContain("<path")

    expect(icons.href("Zip")).toBe("#kilo-file-icons-Zip")
    symbols = doc.querySelectorAll("#kilo-file-icons-sprite symbol")
    expect(symbols.length).toBe(2)
    expect(symbols[1]!.getAttribute("viewBox")).toBe("0 0 24 24")

    expect(icons.href("MissingIcon")).toBe("#kilo-file-icons-MissingIcon")
    expect(doc.querySelectorAll("symbol").length).toBe(2)
  })

  test("keeps provider symbols in a separate lazy sprite", () => {
    const doc = mount()
    const icons = load("provider-icons/sprite.svg")

    expect(icons.href("zenmux")).toBe("#kilo-provider-icons-zenmux")
    const symbols = doc.querySelectorAll("#kilo-provider-icons-sprite symbol")
    expect(symbols.length).toBe(1)
    expect(symbols[0]!.getAttribute("viewBox")).toBe("0 0 20 20")
    expect(symbols[0]!.getAttribute("fill")).toBe("none")
    expect(doc.querySelector("#kilo-file-icons-sprite")).toBeNull()
  })
})
