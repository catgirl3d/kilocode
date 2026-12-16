/**
 * happy-dom has no layout: its IntersectionObserver never reports anything and it has no idle callbacks.
 * These report every observed element as on screen, asynchronously like a browser does. The real
 * scrolling behavior is covered in Chromium by tests/history-row-actions.spec.ts.
 */
export class OnScreenObserver {
  private readonly active = new Set<Element>()

  constructor(private readonly callback: IntersectionObserverCallback) {}

  observe(target: Element) {
    this.active.add(target)
    queueMicrotask(() => {
      if (!this.active.has(target)) return
      this.callback(
        [{ target, isIntersecting: true } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      )
    })
  }

  unobserve(target: Element) {
    this.active.delete(target)
  }

  disconnect() {
    this.active.clear()
  }

  takeRecords() {
    return []
  }
}

const cancelled = new Set<number>()
let seq = 0

export const idle = {
  requestIdleCallback: (callback: IdleRequestCallback) => {
    const id = ++seq
    queueMicrotask(() => {
      if (!cancelled.delete(id)) callback({ didTimeout: false, timeRemaining: () => 50 })
    })
    return id
  },
  cancelIdleCallback: (id: number) => {
    cancelled.add(id)
  },
}
