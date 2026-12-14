// fork_change - new file

/** Lines of a collapsed user message that stay visible. */
export const PREVIEW_LINES = 8

/** Up to this many lines render in full, so collapsing always hides at least three. */
export const FOLD_LINES = 10

/** `scrollHeight` is rounded to whole pixels. */
const SLACK = 1

interface CollapseMeasure {
  /** `scrollHeight` of the text element, which has no padding or border. */
  content: number
  lineHeight: number
  expanded: boolean
  /** False when another preview (an injected prompt) owns this message. */
  managed?: boolean
}

export function collapseMode(input: CollapseMeasure): "short" | "collapsed" | "expanded" {
  if (input.managed === false) return "short"
  if (input.content <= input.lineHeight * FOLD_LINES + SLACK) return "short"
  return input.expanded ? "expanded" : "collapsed"
}
