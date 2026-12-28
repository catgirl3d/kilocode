import { expect, test, type Page } from "@playwright/test"

const GLOBALS = "colorScheme:dark;theme:kilo-vscode;vscodeTheme:dark-modern"
const STORY_ID = "settings--agent-behaviour-personality"
const BUILTIN = /^You are Kilo, a pragmatic senior software engineer/

function open(page: Page) {
  return page.goto(`/iframe.html?id=${STORY_ID}&viewMode=story&globals=${GLOBALS}`, {
    waitUntil: "load",
  })
}

test.describe("personality settings", () => {
  test("edits the personality and returns to the built-in text", async ({ page }) => {
    await open(page)
    await page.getByRole("button", { name: "Edit", exact: true }).click()

    const field = page.getByRole("textbox", { name: "Personality" })
    const reset = page.getByRole("button", { name: "Reset to built-in" })
    const saved = page.getByTestId("personality-save")

    await expect(field).toHaveValue(BUILTIN)
    await expect(reset).toBeDisabled()

    await field.fill("Custom soul")
    await expect(saved).toHaveText('{"soul":"Custom soul"}')
    await expect(reset).toBeEnabled()

    await reset.click()
    await expect(field).toHaveValue(BUILTIN)
    await expect(saved).toHaveText("{}")
    await expect(reset).toBeDisabled()
  })

  test("keeps a new line typed after the built-in text", async ({ page }) => {
    await open(page)
    await page.getByRole("button", { name: "Edit", exact: true }).click()

    const field = page.getByRole("textbox", { name: "Personality" })
    await field.focus()
    await page.keyboard.press("ControlOrMeta+End")
    await page.keyboard.press("Enter")
    await page.keyboard.type("More")

    await expect(field).toHaveValue(/\nMore$/)
  })
})
