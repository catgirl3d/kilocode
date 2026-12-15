import assert from "node:assert/strict"
import { harness } from "./comment-harness"
import type { SessionContextValue } from "../../webview-ui/src/context/session-types"
import type { ExtensionMessage, WebviewMessage } from "../../webview-ui/src/types/messages"

const { mount, wait } = await harness<{ type: string }>()

const polled: string[] = []
const { post } = await import("../../webview-ui/src/utils/webview-message")
// Answers every poll the way the extension host does, so the poller never waits for a lost reply.
Object.assign(globalThis, {
  acquireVsCodeApi: () => ({
    postMessage: (message: WebviewMessage) => {
      if (message.type !== "requestBackgroundJobs") return
      polled.push(message.sessionID)
      post({ type: "backgroundJobsLoaded", sessionID: message.sessionID, requestID: message.requestID, jobs: [] })
    },
    getState: () => undefined,
    setState: () => {},
  }),
})

const { ServerProvider } = await import("../../webview-ui/src/context/server")
const { ConfigProvider } = await import("../../webview-ui/src/context/config")
const { NotificationsProvider } = await import("../../webview-ui/src/context/notifications")
const { ProviderProvider } = await import("../../webview-ui/src/context/provider")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { SessionProvider, useSession } = await import("../../webview-ui/src/context/session")
const { pollBackgroundJobs } = await import("../../webview-ui/src/components/chat/background-jobs")

const view = { value: undefined as SessionContextValue | undefined }
const Probe = () => {
  view.value = useSession()
  pollBackgroundJobs()
  return null
}

const dispose = mount(() => (
  <DialogProvider>
    <ServerProvider>
      <ProviderProvider>
        <ConfigProvider>
          <NotificationsProvider>
            <SessionProvider>
              <Probe />
            </SessionProvider>
          </NotificationsProvider>
        </ConfigProvider>
      </ProviderProvider>
    </ServerProvider>
  </DialogProvider>
))

const emit = async (message: ExtensionMessage) => {
  post(structuredClone(message))
  await wait()
}
/** The sessions polled during one and a half poll intervals. */
const collect = async () => {
  polled.length = 0
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  return [...new Set(polled)]
}

const session = view.value
assert(session, "Probe did not run")

session.selectSession("ses_a")
assert.deepEqual(await collect(), [], "polls while the CLI is not connected")

await emit({ type: "connectionState", state: "connected" })
assert.deepEqual(await collect(), ["ses_a"], "does not poll the session once connected")

await emit({ type: "connectionState", state: "connecting" })
assert.deepEqual(await collect(), [], "polls while the event stream reopens")

await emit({ type: "connectionState", state: "connected" })
session.selectCloudSession("remote")
assert.equal(session.currentSessionID(), "cloud:remote")
assert.deepEqual(await collect(), [], "polls a cloud preview, which the CLI does not know")

session.selectSession("ses_b")
assert.deepEqual(await collect(), ["ses_b"], "does not resume polling after a cloud preview")

dispose()
process.exit(0)
