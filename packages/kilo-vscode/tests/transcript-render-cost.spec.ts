import { expect, test, type Page } from "@playwright/test"

const GLOBALS = "colorScheme:dark;theme:kilo-vscode;vscodeTheme:dark-modern"

async function open(page: Page, id: string) {
  await page.goto(`/iframe.html?id=${id}&viewMode=story&globals=${GLOBALS}`, { waitUntil: "load" })
  await page.evaluate(() => document.fonts.ready)
}

async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const next = (left: number) => (left === 0 ? resolve() : requestAnimationFrame(() => next(left - 1)))
        next(10)
      }),
  )
}

// Virtua marks its container `pointer-events: none` while the list scrolls. The
// value inherits, so each scroll start and stop restyles every mounted row.
test("rows keep their pointer events while the transcript scrolls", async ({ page }) => {
  await open(page, "chat--message-list-layout-correction")
  const list = page.locator(".message-list")
  await expect(list.locator("[data-message]").first()).toBeVisible()
  await settle(page)

  // Virtua ends the scrolling state 150ms after the last scroll event, so
  // sample on every frame inside the page while the wheel turns.
  const sampled = list.evaluate(
    (el) =>
      new Promise<{ moved: number; values: string[] }>((resolve) => {
        const start = el.scrollTop
        const values = new Set<string>()
        const step = (left: number) => {
          const row = el.querySelector("[data-message]")
          if (row) values.add(getComputedStyle(row).pointerEvents)
          if (left === 0) return resolve({ moved: start - el.scrollTop, values: [...values] })
          requestAnimationFrame(() => step(left - 1))
        }
        step(60)
      }),
  )
  await list.hover()
  for (const _ of [1, 2, 3, 4, 5]) await page.mouse.wheel(0, -100)

  const result = await sampled
  expect(result.moved).toBeGreaterThan(200)
  expect(result.values).toEqual(["auto"])
})

test.describe("long sub-agent card", () => {
  const rows = (page: Page) => page.locator('[data-slot="task-tool-item"]:has([data-slot="task-tool-subtitle"])')
  const box = (page: Page) => page.locator('[data-component="tool-output"][data-scrollable]')

  test.beforeEach(async ({ page }) => {
    await open(page, "labs-tool-call-lab--long-subagent-card")
    await expect(rows(page)).toHaveCount(120)
    await settle(page)
    // A running card follows its newest call until the user scrolls it.
    expect(await box(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(1000)
    await box(page).hover()
  })

  test("skips rendering of tool calls far outside the card viewport", async ({ page }) => {
    const rendered = (index: number) =>
      rows(page)
        .nth(index)
        .locator('[data-slot="task-tool-title"]')
        .evaluate((el) => el.checkVisibility({ contentVisibilityAuto: true }))

    expect(await rendered(119)).toBe(true)
    expect(await rendered(0)).toBe(false)

    for (const _ of Array.from({ length: 30 })) await page.mouse.wheel(0, -100)
    await expect.poll(() => box(page).evaluate((el) => el.scrollTop)).toBe(0)
    await expect.poll(() => rendered(0)).toBe(true)
    await expect.poll(() => rendered(119)).toBe(false)
  })

  test("keeps its scroll height while skipped rows come into view", async ({ page }) => {
    const height = () => box(page).evaluate((el) => el.scrollHeight)
    const first = await height()
    const seen = new Set<number>()
    for (const _ of Array.from({ length: 30 })) {
      await page.mouse.wheel(0, -100)
      await settle(page)
      seen.add(await height())
    }
    expect(await box(page).evaluate((el) => el.scrollTop)).toBe(0)
    expect([...seen]).toEqual([first])
  })
})
