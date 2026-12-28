import { readFileSync } from "node:fs" // fork_change
import type { StorybookConfig } from "storybook-solidjs-vite"
import { mergeConfig } from "vite"
import solidPlugin from "vite-plugin-solid"

// fork_change start - inline .txt imports as strings, as esbuild does for the shipped webview
const text = {
  name: "text-files",
  enforce: "pre" as const,
  load(id: string) {
    if (!id.endsWith(".txt")) return
    return `export default ${JSON.stringify(readFileSync(id, "utf8"))}`
  },
}
// fork_change end

const config: StorybookConfig = {
  framework: "storybook-solidjs-vite",
  stories: ["../webview-ui/src/stories/**/*.stories.@(ts|tsx)"],
  addons: ["@storybook/addon-docs", "@storybook/addon-a11y"],
  staticDirs: [{ from: "../assets/icons", to: "/icons" }],
  refs: {},
  viteFinal: async (config) => {
    return mergeConfig(config, {
      plugins: [solidPlugin(), text], // fork_change
      resolve: {
        conditions: ["browser", "solid", "module", "import"],
      },
      esbuild: {
        jsxImportSource: "solid-js",
        jsx: "automatic",
      },
      worker: {
        format: "es",
      },
    })
  },
}

export default config
