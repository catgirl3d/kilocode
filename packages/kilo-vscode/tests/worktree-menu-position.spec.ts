import { expect, test, type Locator, type Page } from "@playwright/test"

type Box = { x: number; y: number; width: number; height: number }

const GLOBALS = "colorScheme:dark;theme:kilo-vscode;vscodeTheme:dark-modern"

async function openStory(page: Page, id: string) {
  await page.setViewportSize({ width: 340, height: 640 })
  await page.goto(`/iframe.html?id=${id}&viewMode=story&globals=${GLOBALS}`, { waitUntil: "load" })
  await page.addStyleTag({
    content: `*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; }`,
  })
  await page.waitForSelector('[data-component="session-dock"]')
  await page.evaluate(() => document.fonts.ready)
}

async function openMenu(page: Page) {
  const dock = page.locator('[data-component="session-dock"]')
  for (const name of ["New Worktree", "Move to Worktree", "New Session", "Fork Session"]) {
    await expect(dock.getByRole("button", { name, exact: true })).toHaveCount(0)
  }
  const trigger = dock.getByRole("button", { name: "Worktree", exact: true })
  await expect(trigger).toBeVisible()
  // The open menu hides everything outside it from the accessibility tree, so measure the trigger first.
  const anchor = await trigger.boundingBox()
  if (!anchor) throw new Error("trigger missing")
  await trigger.click()
  const menu = page.locator('[data-component="dropdown-menu-content"]:visible')
  await expect(menu).toBeVisible()
  return { anchor, menu }
}

async function rows(menu: Locator) {
  return menu.evaluate((node) =>
    [...node.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-item"]')].map((item) => {
      const label = item.querySelector<HTMLElement>('[data-slot="dropdown-menu-item-label"]')
      return {
        text: label?.textContent?.trim() ?? "",
        disabled: item.hasAttribute("data-disabled"),
        clientWidth: label?.clientWidth ?? 0,
        scrollWidth: label?.scrollWidth ?? 0,
      }
    }),
  )
}

async function expectAboveTrigger(page: Page, anchor: Box, menu: Locator) {
  const box = await menu.boundingBox()
  if (!box) throw new Error("menu missing")
  const viewport = page.viewportSize()
  if (!viewport) throw new Error("viewport missing")
  expect(box.y + box.height).toBeLessThanOrEqual(anchor.y + 1)
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
  expect(box.y).toBeGreaterThanOrEqual(0)
}

test("an empty chat keeps worktree creation in the dock menu", async ({ page }) => {
  await openStory(page, "chat--chat-view-worktree-menu-empty")
  const { anchor, menu } = await openMenu(page)
  await expectAboveTrigger(page, anchor, menu)
  const items = await rows(menu)
  expect(items.map((item) => item.text)).toHaveLength(3)
  expect(items[0]?.text).toBe("New Worktree")
  expect(items[1]?.text.startsWith("New Worktree from")).toBe(true)
  expect(items[2]?.text).toContain("Configure New Worktree")
  expect(items.some((item) => item.text === "Move to Worktree")).toBe(false)
})

test("a chat with messages adds Move to Worktree and stays inside a narrow sidebar", async ({ page }) => {
  await openStory(page, "chat--chat-view-worktree-menu-narrow")
  const { anchor, menu } = await openMenu(page)
  await expectAboveTrigger(page, anchor, menu)
  const items = await rows(menu)
  expect(items.map((item) => item.text)).toHaveLength(4)
  expect(items[0]?.text).toBe("New Worktree")
  expect(items[1]?.text.startsWith("New Worktree from")).toBe(true)
  expect(items[2]?.text).toContain("Configure New Worktree")
  expect(items[3]?.text).toBe("Move to Worktree")
  expect(items[3]?.disabled).toBe(false)
  for (const item of items) expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + 1)
})
