/** @jsxImportSource solid-js */
import type { Meta, StoryObj } from "storybook-solidjs-vite"
import { createSignal, For } from "solid-js"
import { ContextMenu } from "@opencode-ai/ui/context-menu"
import { ContextMenu as KiloContextMenu } from "../components/context-menu"

const meta: Meta = {
  title: "Components/ContextMenu",
  decorators: [
    (Story) => (
      <div style={{ padding: "64px", display: "flex", "justify-content": "center" }}>
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj

export const Default: Story = {
  render: () => (
    <ContextMenu>
      <ContextMenu.Trigger>
        <div
          style={{
            padding: "32px 48px",
            border: "1px dashed var(--border-base)",
            "border-radius": "4px",
            color: "var(--text-weak)",
            "font-size": "13px",
          }}
        >
          Right-click here
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content>
          <ContextMenu.Item>Cut</ContextMenu.Item>
          <ContextMenu.Item>Copy</ContextMenu.Item>
          <ContextMenu.Item>Paste</ContextMenu.Item>
          <ContextMenu.Separator />
          <ContextMenu.Item>Select All</ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  ),
}

export const WithGroups: Story = {
  render: () => (
    <ContextMenu>
      <ContextMenu.Trigger>
        <div
          style={{
            padding: "32px 48px",
            border: "1px dashed var(--border-base)",
            "border-radius": "4px",
            color: "var(--text-weak)",
            "font-size": "13px",
          }}
        >
          Right-click for file menu
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content>
          <ContextMenu.Group>
            <ContextMenu.GroupLabel>Edit</ContextMenu.GroupLabel>
            <ContextMenu.Item>Rename</ContextMenu.Item>
            <ContextMenu.Item>Move to...</ContextMenu.Item>
          </ContextMenu.Group>
          <ContextMenu.Separator />
          <ContextMenu.Item>Delete</ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  ),
}

export const Dismiss: Story = {
  render: () => {
    const [log, setLog] = createSignal<string[]>([])
    const add = (entry: string) => setLog((prev) => [...prev, entry])
    return (
      <div>
        <For each={["one", "two"]}>
          {(id) => (
            <div onMouseDown={() => add(`press ${id}`)}>
              <KiloContextMenu>
                <KiloContextMenu.Trigger as="div" style={{ display: "contents" }}>
                  <button
                    style={{ display: "block", width: "320px", height: "40px" }}
                    onClick={() => add(`open ${id}`)}
                  >
                    Session {id}
                  </button>
                </KiloContextMenu.Trigger>
                <KiloContextMenu.Portal>
                  <KiloContextMenu.Content data-testid={`menu-${id}`}>
                    <KiloContextMenu.Item onSelect={() => add(`rename ${id}`)}>Rename</KiloContextMenu.Item>
                    <KiloContextMenu.Sub>
                      <KiloContextMenu.SubTrigger>Color</KiloContextMenu.SubTrigger>
                      <KiloContextMenu.Portal>
                        <KiloContextMenu.SubContent>
                          <KiloContextMenu.Item onSelect={() => add(`red ${id}`)}>Red</KiloContextMenu.Item>
                        </KiloContextMenu.SubContent>
                      </KiloContextMenu.Portal>
                    </KiloContextMenu.Sub>
                  </KiloContextMenu.Content>
                </KiloContextMenu.Portal>
              </KiloContextMenu>
            </div>
          )}
        </For>
        <output data-testid="log">{log().join(", ")}</output>
      </div>
    )
  },
}
