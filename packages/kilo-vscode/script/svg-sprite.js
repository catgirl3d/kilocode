// fork_change - new file
const path = require("path")

function parseSymbols(content) {
  const icons = {}
  for (const match of content.matchAll(/<symbol\b([^>]*)>([\s\S]*?)<\/symbol>/g)) {
    const attrs = {}
    let id = ""
    for (const attr of match[1].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const value = attr[2] ?? attr[3] ?? ""
      if (attr[1] === "id") id = value
      else attrs[attr[1]] = value
    }
    if (id) icons[id] = { attrs, html: match[2] }
  }
  return icons
}

function spriteModule(file, content) {
  const icons = parseSymbols(content)
  const kind = path.basename(path.dirname(file))
  const host = `kilo-${kind}-sprite`
  const prefix = `kilo-${kind}-`
  return `
const icons = ${JSON.stringify(icons)};
const hostId = ${JSON.stringify(host)};
const prefix = ${JSON.stringify(prefix)};
const inserted = new Set();
function resolve(name) {
  if (typeof document === "undefined") return "#" + prefix + name;
  const icon = icons[name];
  if (icon && !inserted.has(name)) {
    let container = document.getElementById(hostId);
    if (!container) {
      container = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      container.id = hostId;
      container.setAttribute("aria-hidden", "true");
      container.setAttribute("width", "0");
      container.setAttribute("height", "0");
      container.style.position = "absolute";
      container.style.overflow = "hidden";
      container.style.display = "none";
      (document.body ?? document.documentElement).appendChild(container);
    }
    const symbol = document.createElementNS("http://www.w3.org/2000/svg", "symbol");
    symbol.setAttribute("id", prefix + name);
    for (const [key, value] of Object.entries(icon.attrs)) symbol.setAttribute(key, value);
    symbol.innerHTML = icon.html;
    container.appendChild(symbol);
    inserted.add(name);
  }
  return "#" + prefix + name;
}
export default { href: resolve };
`
}

module.exports = { spriteModule }
