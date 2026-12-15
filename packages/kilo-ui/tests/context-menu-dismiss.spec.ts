import { expect, test, type Page } from "@playwright/test"

async function setup(page: Page) {
  await page.goto("/iframe.html?id=components-contextmenu--dismiss&viewMode=story")
  // The backdrop covers the rows while a menu is open, so click by position like a user does.
  const point = async (name: string) => {
    const box = await page.getByRole("button", { name, exact: true }).boundingBox()
    if (!box) throw new Error(`${name} is missing`)
    return [box.x + box.width - 10, box.y + box.height / 2] as const
  }
  const one = await point("Session one")
  const two = await point("Session two")
  await page
    .getByRole("button", { name: "Session one", exact: true })
    .click({ button: "right", position: { x: 10, y: 10 } })
  await expect(page.getByRole("menu")).toHaveCount(1)
  return { one, two, log: page.getByTestId("log") }
}

test("a click on another row only closes the menu", async ({ page }) => {
  const { two, log } = await setup(page)
  await page.mouse.click(...two)
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(log).toHaveText("press one")

  await page.mouse.click(...two)
  await expect(log).toHaveText("press one, press two, open two")
})

test("a click on the row that opened the menu only closes it", async ({ page }) => {
  const { one, log } = await setup(page)
  await page.mouse.click(...one)
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(log).toHaveText("press one")
})

test("a right click on another row moves the menu there", async ({ page }) => {
  const { two, log } = await setup(page)
  await page.mouse.click(...two, { button: "right" })
  await expect(page.getByTestId("menu-one")).toHaveCount(0)
  await expect(page.getByTestId("menu-two")).toBeVisible()
  await expect(log).toHaveText("press one")
})

test("submenu items stay clickable above the backdrop", async ({ page }) => {
  const { log } = await setup(page)
  await page.getByRole("menuitem", { name: "Color" }).hover()
  await page.getByRole("menuitem", { name: "Red" }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(log).toContainText("red one")
})

test("an open menu does not restyle the page", async ({ page }) => {
  await setup(page)
  expect(await page.evaluate(() => getComputedStyle(document.body).pointerEvents)).toBe("auto")
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("")
})
