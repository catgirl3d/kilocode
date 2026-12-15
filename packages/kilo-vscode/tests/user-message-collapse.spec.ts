import { expect, test, type Locator, type Page } from "@playwright/test"

const GLOBALS = "colorScheme:dark;theme:kilo-vscode;vscodeTheme:dark-modern"

async function open(page: Page) {
  await page.setViewportSize({ width: 420, height: 720 })
  await page.goto(`/iframe.html?id=chat--user-message-long&viewMode=story&globals=${GLOBALS}`, { waitUntil: "load" })
  await page.waitForSelector('[data-lines="11"] [data-slot="user-message-content"]')
  await page.evaluate(() => document.fonts.ready)
  await page.waitForSelector('[data-lines="11"] [data-slot="user-message-collapsible"][data-collapsed]')
}

function lines(content: Locator) {
  return content.evaluate((el) => {
    const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight)
    return {
      visible: el.clientHeight / lineHeight,
      total: el.scrollHeight / lineHeight,
    }
  })
}

test.describe("user message collapse", () => {
  test("shows a ten-line message in full without a toggle", async ({ page }) => {
    await open(page)
    const message = page.locator('[data-lines="10"]')
    await expect(message.locator('[data-slot="user-message-collapse-toggle"]')).toHaveCount(0)
    expect((await lines(message.locator('[data-slot="user-message-content"]'))).visible).toBeCloseTo(10, 1)
  })

  test("collapses an eleven-line message to eight lines", async ({ page }) => {
    await open(page)
    const message = page.locator('[data-lines="11"]')
    const toggle = message.locator('[data-slot="user-message-collapse-toggle"]')
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    const value = await lines(message.locator('[data-slot="user-message-content"]'))
    expect(value.visible).toBeCloseTo(8.5, 1)
    expect(value.total).toBeCloseTo(11, 1)
  })

  test("toggles from the keyboard and keeps focus on the toggle", async ({ page }) => {
    await open(page)
    const message = page.locator('[data-lines="11"]')
    const toggle = message.locator('[data-slot="user-message-collapse-toggle"]')
    const content = message.locator('[data-slot="user-message-content"]')

    await toggle.focus()
    await page.keyboard.press("Enter")
    await expect(toggle).toHaveAttribute("aria-expanded", "true")
    expect((await lines(content)).visible).toBeCloseTo(11, 1)
    await expect(toggle).toBeFocused()

    await page.keyboard.press("Enter")
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    expect((await lines(content)).visible).toBeCloseTo(8.5, 1)
    await expect(toggle).toBeFocused()
  })

  test("keeps the toggle above the copy row", async ({ page }) => {
    await open(page)
    const message = page.locator('[data-lines="11"]')
    await message.hover()
    const toggle = await message.locator('[data-slot="user-message-collapse-toggle"]').boundingBox()
    const copy = await message.locator('[data-slot="user-message-copy-wrapper"] button[data-icon="copy"]').boundingBox()
    if (!toggle || !copy) throw new Error("toggle or copy button is not visible")
    expect(toggle.y + toggle.height).toBeLessThanOrEqual(copy.y + 0.5)
  })
})
