// fork_change - new file
import { onCleanup } from "solid-js"

// Stop a batch when less idle time than this is left, so it does not delay the next frame.
const RESERVE_MS = 4
// A busy main thread may never go idle; after this delay one element per callback runs anyway.
const TIMEOUT_MS = 200

/**
 * Runs a job once per element, in idle time, after the element scrolls on screen. An element that
 * leaves the screen before its turn waits until it returns, so fast scrolling stays smooth.
 */
export function createOnScreen() {
  const jobs = new Map<Element, () => void>()
  const visible = new Set<Element>()
  let idle: number | undefined

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting && jobs.has(entry.target)) visible.add(entry.target)
      if (!entry.isIntersecting) visible.delete(entry.target)
    }
    schedule()
  })

  const forget = (el: Element) => {
    jobs.delete(el)
    visible.delete(el)
    observer.unobserve(el)
  }

  const schedule = () => {
    if (idle !== undefined || visible.size === 0) return
    idle = requestIdleCallback(
      (deadline) => {
        idle = undefined
        for (const el of visible) {
          const job = jobs.get(el)
          forget(el)
          job?.()
          if (deadline.timeRemaining() < RESERVE_MS) break
        }
        schedule()
      },
      { timeout: TIMEOUT_MS },
    )
  }

  onCleanup(() => {
    if (idle !== undefined) cancelIdleCallback(idle)
    observer.disconnect()
  })

  return (el: Element, job: () => void) => {
    jobs.set(el, job)
    observer.observe(el)
    onCleanup(() => forget(el))
  }
}
