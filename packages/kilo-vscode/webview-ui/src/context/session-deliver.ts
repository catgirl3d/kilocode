// fork_change - new file
import type { WebviewMessage } from "../types/messages"

/**
 * Post through the webview channel. The channel throws when it cannot clone a
 * message (a store proxy, for example); report that to `failed` instead of
 * leaving a send half-done, and tell the caller whether the message went out.
 */
export function createDeliver(post: (message: WebviewMessage) => void) {
  return (failed: (error: string) => void, message: WebviewMessage) => {
    try {
      post(message)
      return true
    } catch (err) {
      console.error("[Kilo New] Webview could not post a message:", err)
      failed(err instanceof Error ? err.message : String(err))
      return false
    }
  }
}
