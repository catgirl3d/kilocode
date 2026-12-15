// fork_change start - open menus without the Kobalte modal lock
import { createEffect, createSignal, onCleanup } from "solid-js"
import { ContextMenu as Base, type ContextMenuProps } from "@opencode-ai/ui/context-menu"
// fork_change end

export * from "@opencode-ai/ui/context-menu"

// fork_change start
/**
 * The Kobalte modal lock sets inherited styles on `body`, which restyles the whole page on every open.
 * A transparent backdrop keeps its behavior without that cost: a click outside only closes the menu.
 * It is a plain element on `body` because a Solid portal would pass its clicks to the menu's parents.
 */
function Root(props: ContextMenuProps) {
  const [open, setOpen] = createSignal(false)
  createEffect(() => {
    if (!open()) return
    const backdrop = document.createElement("div")
    backdrop.dataset.component = "context-menu-backdrop"
    document.body.append(backdrop)
    onCleanup(() => backdrop.remove())
  })
  return (
    <Base
      modal={false}
      {...props}
      onOpenChange={(value) => {
        setOpen(value)
        props.onOpenChange?.(value)
      }}
    />
  )
}

export const ContextMenu = Object.assign(Root, Base)
// fork_change end
