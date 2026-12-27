// fork_change - new file
import { createEffect, createSignal, on, onCleanup, type Accessor, type Component } from "solid-js"
import { DropdownMenu } from "@kilocode/kilo-ui/dropdown-menu"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { useGitDiff, type GitDiffKind } from "../../hooks/useGitDiff"
import { OverflowItems, type OverflowItem } from "./PromptOverflow"

type Props = {
  session: Accessor<string | undefined>
  disabled: Accessor<boolean>
  attach: (path: string) => void
  focus: () => void
}

const EMPTY_KEYS = {
  staged: "prompt.gitDiff.empty.staged",
  unstaged: "prompt.gitDiff.empty.unstaged",
  local: "prompt.gitDiff.empty.local",
  branch: "prompt.gitDiff.empty.branch",
} as const satisfies Record<GitDiffKind, string>

export const GitDiffMenu: Component<Props> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const diff = useGitDiff(vscode)
  const [base, setBase] = createSignal<string | undefined>()
  const [checked, setChecked] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  let seq = 0
  let epoch = 0
  let disposed = false
  let attached = false

  onCleanup(() => {
    disposed = true
    seq++
    epoch++
  })

  createEffect(
    on(props.session, () => {
      seq++
      epoch++
      setBase(undefined)
      setChecked(false)
      setBusy(false)
    }),
  )

  const load = async () => {
    const session = props.session()
    const id = ++seq
    setChecked(false)
    setBase(undefined)
    const value = await diff.base(session).catch(() => undefined)
    if (disposed || props.session() !== session || id !== seq) return
    setBase(value)
    setChecked(true)
  }

  const attach = async (kind: GitDiffKind) => {
    if (props.disabled() || busy()) return
    if (kind === "branch" && (!checked() || !base())) return
    const session = props.session()
    const generation = epoch
    const current = () => !disposed && generation === epoch && props.session() === session && !props.disabled()

    setBusy(true)
    try {
      const result = await diff.write(kind, session)
      if (!current()) return
      if ("empty" in result) {
        showToast({ title: language.t(EMPTY_KEYS[kind]) })
        return
      }
      props.attach(result.path)
      attached = true
    } catch (error) {
      if (!current()) return
      const message = error instanceof Error ? error.message : String(error)
      showToast({ variant: "error", title: language.t("prompt.gitDiff.failed"), description: message })
    } finally {
      if (generation === epoch) setBusy(false)
    }
  }

  // One array for the menu's lifetime: a new one remounts the rows and drops the keyboard focus.
  const items: OverflowItem[] = [
    {
      key: "staged",
      icon: "git-commit",
      get label() {
        return language.t("prompt.gitDiff.staged")
      },
      get description() {
        return language.t("prompt.gitDiff.staged.description")
      },
      run: () => void attach("staged"),
    },
    {
      key: "unstaged",
      icon: "git-commit",
      get label() {
        return language.t("prompt.gitDiff.unstaged")
      },
      get description() {
        return language.t("prompt.gitDiff.unstaged.description")
      },
      run: () => void attach("unstaged"),
    },
    {
      key: "local",
      icon: "git-commit",
      get label() {
        return language.t("prompt.gitDiff.local")
      },
      get description() {
        return language.t("prompt.gitDiff.local.description")
      },
      run: () => void attach("local"),
    },
    {
      key: "branch",
      icon: "branch",
      get label() {
        const value = base()
        return value ? language.t("prompt.gitDiff.branch.vs", { base: value }) : language.t("prompt.gitDiff.branch")
      },
      get description() {
        return checked() && !base()
          ? language.t("prompt.gitDiff.branch.unavailable")
          : language.t("prompt.gitDiff.branch.description")
      },
      get disabled() {
        return !checked() || !base()
      },
      run: () => void attach("branch"),
    },
  ]

  return (
    <DropdownMenu
      gutter={4}
      placement="top-end"
      onOpenChange={(open) => {
        if (open) {
          attached = false
          void load()
        }
      }}
    >
      <Tooltip value={language.t("prompt.action.gitDiff")} placement="top" openDelay={0}>
        <DropdownMenu.Trigger
          as={IconButton}
          icon="git-commit"
          variant="ghost"
          size="small"
          disabled={props.disabled() || busy()}
          loading={busy()}
          aria-label={language.t("prompt.action.gitDiff")}
        />
      </Tooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          class="prompt-more-menu"
          onCloseAutoFocus={() => {
            // Kobalte focuses the trigger right after this callback, so the prompt takes focus back in a microtask.
            // A menu closed before the reply already has the prompt focused by attachDiff.
            if (attached) queueMicrotask(() => props.focus())
          }}
        >
          <OverflowItems items={items} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  )
}
