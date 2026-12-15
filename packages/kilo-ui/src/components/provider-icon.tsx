// fork_change start - lazy per-symbol lookup instead of inlining the whole provider-icons sprite
import type { Component, JSX } from "solid-js"
import { createMemo, splitProps } from "solid-js"
import sprite from "../../../ui/src/components/provider-icons/sprite.svg"
import { iconNames, type IconName } from "./provider-icons/types"

export type ProviderIconProps = JSX.SVGElementTags["svg"] & {
  id: string
}

type Sprite = { href: (name: string) => string }

const source = sprite as unknown as string | Sprite
const link = (name: string) => (typeof source === "string" ? `${source}#${name}` : source.href(name))

export const ProviderIcon: Component<ProviderIconProps> = (props) => {
  const [local, rest] = splitProps(props, ["id", "class", "classList"])
  const resolved = createMemo(() => (iconNames.includes(local.id as IconName) ? local.id : "synthetic"))
  return (
    <svg
      data-component="provider-icon"
      {...rest}
      classList={{
        ...local.classList,
        [local.class ?? ""]: !!local.class,
      }}
    >
      <use href={link(resolved())} />
    </svg>
  )
}
// fork_change end
