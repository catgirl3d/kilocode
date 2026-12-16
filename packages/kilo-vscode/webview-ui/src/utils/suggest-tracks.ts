// fork_change - new file
import type { SuggestionRequest } from "@kilocode/sdk/v2/client"

export type ReviewTrack = NonNullable<SuggestionRequest["tracks"]>[number]

// A record, so a track added on the backend fails the typecheck until it has a label.
const labels: Record<ReviewTrack, string> = {
  "business logic": "suggest.track.logic",
  "duplication and dead code": "suggest.track.cleanup",
  performance: "suggest.track.performance",
  security: "suggest.track.security",
  "deploy safety": "suggest.track.deploy",
}

export const REVIEW_TRACKS = Object.entries(labels).map(([id, label]) => ({ id: id as ReviewTrack, label }))

// The transcript unmounts rows that leave the screen, so a card cannot keep the user's edits itself.
const edits = new Map<string, ReviewTrack[]>()

export const recallTracks = (id: string) => edits.get(id)
export const rememberTracks = (id: string, tracks: ReviewTrack[]) => void edits.set(id, tracks)
export const forgetTracks = (id: string) => void edits.delete(id)
