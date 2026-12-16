import { expect, test } from "@playwright/test"

const GLOBALS = "colorScheme:dark;theme:kilo-vscode;vscodeTheme:dark-modern"

test.describe("history row actions", () => {
  test("mount only for rows on screen and stay after the row scrolls away", async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 150 })
    await page.goto(`/iframe.html?id=history-sessionlist--with-items&viewMode=story&globals=${GLOBALS}`, {
      waitUntil: "load",
    })

    const row = (id: string) => page.locator(".session-row", { has: page.locator(`[data-key="${id}"]`) })
    const actions = (id: string) => row(id).locator('[data-slot="session-row-actions"]')

    await expect(actions("s1")).toHaveCount(1)
    await expect(row("s4")).toHaveCount(1)
    await expect(row("s4")).not.toBeInViewport()
    await expect(actions("s4")).toHaveCount(0)

    await row("s4").scrollIntoViewIfNeeded()
    await expect(actions("s4")).toHaveCount(1)
    await expect(row("s1")).not.toBeInViewport()
    await expect(actions("s1")).toHaveCount(1)
  })
})
