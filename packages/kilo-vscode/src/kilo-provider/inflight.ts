// fork_change - new file
// In-flight webview sends by message ID, so a delete of a prompt waits until its
// send has reached the CLI queue (or failed) instead of racing it.
export function createInflight() {
  const runs = new Map<string, Promise<void>>()
  return {
    async track(id: unknown, run: Promise<void>) {
      if (typeof id !== "string") return run
      runs.set(id, run)
      await run.finally(() => {
        if (runs.get(id) === run) runs.delete(id)
      })
    },
    // Waits for an in-flight send of this prompt, but at most `limit` ms, so the
    // delete still answers before the webview's 10 s removal timeout gives up.
    wait(id: string, limit = 5_000) {
      const run = runs.get(id)
      if (!run) return undefined
      const timer = Promise.withResolvers<void>()
      const handle = setTimeout(timer.resolve, limit)
      return Promise.race([run, timer.promise]).finally(() => clearTimeout(handle))
    },
  }
}
