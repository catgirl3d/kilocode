import assert from "node:assert/strict"
import { For, type JSX } from "solid-js"
import { harness } from "./comment-harness"
import type { SuggestionRequest, WebviewMessage } from "../../webview-ui/src/types/messages"

const { mount, root, wait } = await harness<{ type: string }>()

const sent: WebviewMessage[] = []
const api = {
  // The real webview channel clones what it sends, so a Solid proxy must fail here too.
  postMessage: (message: WebviewMessage) => {
    sent.push(structuredClone(message))
  },
  getState: () => undefined,
  setState: () => {},
}
Object.assign(globalThis, { acquireVsCodeApi: () => api })

const { SuggestBar } = await import("../../webview-ui/src/components/chat/SuggestBar")
const { ServerProvider } = await import("../../webview-ui/src/context/server")
const { ProviderProvider } = await import("../../webview-ui/src/context/provider")
const { ConfigProvider } = await import("../../webview-ui/src/context/config")
const { NotificationsProvider } = await import("../../webview-ui/src/context/notifications")
const { SessionProvider, useSession } = await import("../../webview-ui/src/context/session")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { post } = await import("../../webview-ui/src/utils/webview-message")
const { createSignal, Show } = await import("solid-js")

const [shown, setShown] = createSignal(true)
const Cards = () => {
  const session = useSession()
  return (
    <Show when={shown()}>
      <For each={session.suggestions()}>{(item) => <SuggestBar request={item} />}</For>
    </Show>
  )
}
const shell = (): JSX.Element => (
  <DialogProvider>
    <ServerProvider>
      <ProviderProvider>
        <ConfigProvider>
          <NotificationsProvider>
            <SessionProvider>
              <Cards />
            </SessionProvider>
          </NotificationsProvider>
        </ConfigProvider>
      </ProviderProvider>
    </ServerProvider>
  </DialogProvider>
)

const sid = "ses_suggest"
const stamp = "2026-01-01T00:00:00.000Z"
const emit = async (data: { type: string } & Record<string, unknown>) => {
  post(structuredClone(data))
  await wait()
}
const suggest = (id: string, tracks?: SuggestionRequest["tracks"]) =>
  emit({
    type: "suggestionRequest",
    suggestion: {
      id,
      sessionID: sid,
      text: "Review the changes?",
      actions: [{ label: "Start review", prompt: "/review uncommitted" }],
      tracks,
    } satisfies SuggestionRequest,
  })
const boxes = () => [...root.querySelectorAll<HTMLInputElement>('[data-slot="suggest-bar-tracks"] input')]
const names = () =>
  [...root.querySelectorAll('[data-slot="suggest-bar-tracks"] [data-slot="checkbox-checkbox-label"]')].map((node) =>
    node.textContent?.trim(),
  )
const checked = () => names().filter((_, index) => boxes().at(index)?.checked)
const toggle = async (name: string) => {
  const box = boxes().at(names().indexOf(name))
  assert(box, `${name} renders`)
  box.click()
  await wait()
}
const start = () => {
  const node = root.querySelector<HTMLButtonElement>('[data-slot="suggest-bar-actions"] button')
  assert(node, "the start button renders")
  return node
}
const accepts = () => sent.filter((item) => item.type === "suggestionAccept")

const dispose = mount(shell)
try {
  await wait()
  await emit({
    type: "sessionCreated",
    session: { id: sid, title: sid, createdAt: stamp, updatedAt: stamp },
  })

  // a. Every track is offered, and only the agent's choice is checked.
  await suggest("sug-1", ["business logic", "security"])
  assert.deepEqual(names(), ["Logic", "Duplicates and dead code", "Performance", "Security", "Deploy safety"])
  assert.deepEqual(checked(), ["Logic", "Security"])

  // b. The user's edits survive the row leaving the screen and coming back.
  await toggle("Security")
  await toggle("Performance")
  assert.deepEqual(checked(), ["Logic", "Performance"])
  setShown(false)
  await wait()
  setShown(true)
  await wait()
  assert.deepEqual(checked(), ["Logic", "Performance"], "a remounted card keeps the user's choice")

  // c. A review needs at least one track.
  await toggle("Logic")
  await toggle("Performance")
  assert.equal(start().disabled, true, "nothing to review without a track")
  await toggle("Deploy safety")
  await toggle("Logic")
  assert.equal(start().disabled, false)

  // d. One click sends exactly the checked tracks, and the boxes lock while it is on the way.
  start().click()
  await wait()
  assert.deepEqual(accepts(), [
    {
      type: "suggestionAccept",
      requestID: "sug-1",
      sessionID: sid,
      index: 0,
      tracks: ["business logic", "deploy safety"],
    },
  ])
  assert(
    boxes().every((box) => box.disabled),
    "the choice cannot change after it was sent",
  )

  // e. A failed start keeps the choice for another try.
  await emit({ type: "suggestionError", requestID: "sug-1" })
  assert.deepEqual(checked(), ["Logic", "Deploy safety"])
  await emit({ type: "suggestionResolved", requestID: "sug-1" })

  // f. A suggestion without tracks stays a plain card.
  sent.splice(0)
  await suggest("sug-2")
  assert.equal(boxes().length, 0)
  start().click()
  await wait()
  assert.deepEqual(accepts(), [
    { type: "suggestionAccept", requestID: "sug-2", sessionID: sid, index: 0, tracks: undefined },
  ])
  await emit({ type: "suggestionResolved", requestID: "sug-2" })

  // g. The agent's choice goes out as it is when the user changes nothing.
  sent.splice(0)
  await suggest("sug-3", ["performance"])
  start().click()
  await wait()
  assert.deepEqual(accepts(), [
    { type: "suggestionAccept", requestID: "sug-3", sessionID: sid, index: 0, tracks: ["performance"] },
  ])
} finally {
  dispose()
}
process.exit(0)
