// fork_change - new file
import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import type { SessionModelUsage } from "../types/messages"

type Grant = { view: object; scope: string; expiresAt: number }

/**
 * Show a dollar grant only with model usage from the same scope. While a refresh brings one side
 * ahead of the other, keep the last matched pair until its grant expires instead of hiding the cost.
 */
export function createDollarPair<G extends Grant>(input: {
  grant: Accessor<G | undefined>
  usage: Accessor<{ data?: SessionModelUsage; dollarScope?: string } | undefined>
}) {
  const [clock, tick] = createSignal(0)
  const pair = createMemo<{ grant: G; data: SessionModelUsage } | undefined>((prev) => {
    clock()
    const grant = input.grant()
    if (!grant) return
    const entry = input.usage()
    if (entry?.data && entry.dollarScope === grant.scope) return { grant, data: entry.data }
    if (prev && prev.grant.view === grant.view && Date.now() < prev.grant.expiresAt) return prev
  })
  createEffect(() => {
    const value = pair()
    if (!value || value.grant === input.grant()) return
    const timer = setTimeout(() => tick((n) => n + 1), value.grant.expiresAt - Date.now())
    onCleanup(() => clearTimeout(timer))
  })
  return pair
}
