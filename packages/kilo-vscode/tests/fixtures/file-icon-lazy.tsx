import assert from "node:assert/strict"
import { Window } from "happy-dom"

const window = new Window({ url: "https://kilo.test" })
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  MutationObserver: window.MutationObserver,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  getComputedStyle: window.getComputedStyle.bind(window),
})

const { createSignal } = await import("solid-js")
const { render } = await import("solid-js/web")
const { FileIcon } = await import("@kilocode/kilo-ui/file-icon")
const { ProviderIcon } = await import("@kilocode/kilo-ui/provider-icon")

const root = document.createElement("div")
document.body.append(root)
assert.equal(document.getElementById("kilo-file-icons-sprite"), null, "file sprite stays empty before rendering")
assert.equal(
  document.getElementById("kilo-provider-icons-sprite"),
  null,
  "provider sprite stays empty before rendering",
)

const [path, setPath] = createSignal("src/index.ts")
const dispose = render(
  () => (
    <>
      <FileIcon node={{ path: path(), type: "file" }} />
      <ProviderIcon id="openai" />
    </>
  ),
  root,
)
try {
  const fileHost = document.getElementById("kilo-file-icons-sprite")
  assert.ok(fileHost, "rendering a file icon creates the lazy file sprite")
  assert.equal(fileHost.querySelectorAll("symbol").length, 1, "only the requested file symbol is inserted")

  const fileHref = () => root.querySelector("svg[data-component='file-icon'] use")?.getAttribute("href")
  const first = fileHref()
  assert.match(first ?? "", /^#kilo-file-icons-/, "the file icon points at its namespaced symbol")

  setPath("README.md")
  await Promise.resolve()
  const second = fileHref()
  assert.notEqual(second, first, "changing the file path updates the symbol reference")
  assert.equal(fileHost.querySelectorAll("symbol").length, 2, "only the newly requested symbol is added")

  setPath("README.md")
  await Promise.resolve()
  assert.equal(fileHost.querySelectorAll("symbol").length, 2, "reusing an icon does not duplicate its symbol")

  const providerHost = document.getElementById("kilo-provider-icons-sprite")
  assert.ok(providerHost, "rendering a provider icon creates the lazy provider sprite")
  assert.equal(providerHost.querySelectorAll("symbol").length, 1, "only the requested provider symbol is inserted")
  assert.equal(
    root.querySelector("svg[data-component='provider-icon'] use")?.getAttribute("href"),
    "#kilo-provider-icons-openai",
    "the provider icon points at its namespaced symbol",
  )
} finally {
  dispose()
  await window.happyDOM.close()
}
