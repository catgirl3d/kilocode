// fork_change - new file
import TRIGGERS from "./tracks.txt"

/** The review tracks a user can pick. Each name is a row of tracks.txt, and `/review` reads it as guidance. */
export const TRACKS = [
  "business logic",
  "duplication and dead code",
  "performance",
  "security",
  "deploy safety",
] as const
export type Track = (typeof TRACKS)[number]

/** Put the shared track table into a prompt, keeping the indent of its `$TRACKS` line. */
export function withTriggers(prompt: string) {
  return prompt.replace(/^( *)\$TRACKS$/m, (_, indent: string) => TRIGGERS.trimEnd().replace(/^(?=.)/gm, indent))
}

/** Limit a `/review` prompt to exact tracks, so the review does not ask which ones to run. */
export function narrow(prompt: string, tracks: readonly Track[]) {
  return `${prompt.trimEnd()} only ${TRACKS.filter((track) => tracks.includes(track)).join(", ")}`
}
