// fork_change start - lazy per-symbol lookup instead of inlining the whole file-icons sprite
import type { Component } from "solid-js"
import { createMemo, createUniqueId, Show, splitProps } from "solid-js"
import { chooseIconName, type FileIconProps } from "@opencode-ai/ui/file-icon"
import sprite from "../../../ui/src/components/file-icons/sprite.svg"

export type { FileIconProps }

type Sprite = { href: (name: string) => string }

const source = sprite as unknown as string | Sprite
const link = (name: string) => (typeof source === "string" ? `${source}#${name}` : source.href(name))

export const FileIcon: Component<FileIconProps> = (props) => {
  const [local, rest] = splitProps(props, ["node", "class", "classList", "expanded", "mono"])
  const name = createMemo(() => chooseIconName(local.node.path, local.node.type, local.expanded || false))
  const id = `file-icon-mono-${createUniqueId()}`
  return (
    <svg
      data-component="file-icon"
      {...rest}
      classList={{
        ...local.classList,
        [local.class ?? ""]: !!local.class,
      }}
    >
      <Show when={local.mono} fallback={<use href={link(name())} />}>
        <defs>
          <mask id={id} mask-type="alpha">
            <use href={link(name())} />
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="currentColor" mask={`url(#${id})`} />
      </Show>
    </svg>
  )
}
// fork_change end
