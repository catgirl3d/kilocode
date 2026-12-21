import { type ParentComponent } from "solid-js"
import { Base } from "./provider-base"
import { RichProvider } from "./rich-provider"
import { Session } from "./provider-session"
import { MemoryProvider } from "./memory"
import { SessionTagsProvider } from "./session-tags" // fork_change
import { SessionFavoritesProvider } from "./session-favorites" // fork_change
import { FeedbackProvider } from "./feedback"
import { AgentManagerContext } from "./provider" // fork_change

// fork_change start - preserve the shared webview session tag provider lifetime
const Root: ParentComponent<{ agentManager?: boolean }> = (props) => {
  return (
    <AgentManagerContext.Provider value={props.agentManager === true}>
      <Base content={RichProvider}>
        <SessionFavoritesProvider>
          <SessionTagsProvider>{props.children}</SessionTagsProvider>
        </SessionFavoritesProvider>
      </Base>
    </AgentManagerContext.Provider>
  )
}
// fork_change end

const Chat: ParentComponent = (props) => (
  <MemoryProvider>
    <FeedbackProvider>{props.children}</FeedbackProvider>
  </MemoryProvider>
)

export const ProviderShell = { Root, Session, Chat }
