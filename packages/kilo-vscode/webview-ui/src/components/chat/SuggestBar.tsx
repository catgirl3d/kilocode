import { Button } from "@kilocode/kilo-ui/button"
import { Checkbox } from "@kilocode/kilo-ui/checkbox" // fork_change
import { Icon } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import type { Component } from "solid-js"
import { For, Show, createSignal, onCleanup } from "solid-js" // fork_change
import { useLanguage } from "../../context/language"
import { useSession } from "../../context/session"
import type { SuggestionRequest } from "../../types/messages"
// fork_change start
import { REVIEW_TRACKS, forgetTracks, recallTracks, rememberTracks, type ReviewTrack } from "../../utils/suggest-tracks"
// fork_change end

export const SuggestBar: Component<{ request: SuggestionRequest }> = (props) => {
  const session = useSession()
  const language = useLanguage()

  const error = () => session.suggestionErrors().has(props.request.id)
  const responding = () => session.respondingSuggestions().has(props.request.id)

  // fork_change start
  const [tracks, setTracks] = createSignal(recallTracks(props.request.id) ?? props.request.tracks)
  const toggle = (id: ReviewTrack, on: boolean) => {
    const next = REVIEW_TRACKS.map((track) => track.id).filter((track) =>
      track === id ? on : tracks()?.includes(track),
    )
    rememberTracks(props.request.id, next)
    setTracks(next)
  }
  const empty = () => tracks()?.length === 0
  const id = props.request.id
  onCleanup(() => {
    if (!session.suggestions().some((item) => item.id === id)) forgetTracks(id)
  })
  // fork_change end

  const accept = (index: number) => {
    if (responding()) return
    session.acceptSuggestion(props.request.id, index, tracks()) // fork_change
  }

  const dismiss = () => {
    if (responding()) return
    session.dismissSuggestion(props.request.id)
  }

  return (
    <div data-component="suggest-bar">
      <div data-slot="suggest-bar-copy">
        <span data-slot="suggest-bar-icon">
          <Icon name="brain" size="small" />
        </span>
        <span data-slot="suggest-bar-text" dir="auto">
          {props.request.text}
        </span>
      </div>
      <Show when={error()}>
        <div data-slot="suggest-bar-error">
          <Icon name="close" size="small" />
          <span>Failed — try again</span>
        </div>
      </Show>
      {/* fork_change start */}
      <Show when={tracks()}>
        <div data-slot="suggest-bar-tracks" role="group" aria-label={language.t("suggest.tracks")}>
          <For each={REVIEW_TRACKS}>
            {(track) => (
              <Checkbox
                checked={tracks()?.includes(track.id)}
                disabled={responding()}
                onChange={(on) => toggle(track.id, on)}
              >
                {language.t(track.label)}
              </Checkbox>
            )}
          </For>
        </div>
      </Show>
      {/* fork_change end */}
      <div data-slot="suggest-bar-actions">
        <For each={props.request.actions}>
          {(action, index) => (
            <Button
              variant={index() === 0 ? "secondary" : "ghost"}
              size="small"
              disabled={responding() || empty()} // fork_change
              onClick={() => accept(index())}
            >
              {action.label}
            </Button>
          )}
        </For>
        <IconButton
          icon="close"
          variant="ghost"
          size="small"
          disabled={responding()}
          label={language.t("common.dismiss")}
          onClick={dismiss}
        />
      </div>
    </div>
  )
}
