import { expect, test, type Page } from "@playwright/test"

const GLOBALS = "colorScheme:dark;theme:kilo-vscode;vscodeTheme:dark-modern"
const STORY_ID = "settings--agent-behaviour-personality"
const BUILTIN = /^You are Kilo, a pragmatic senior software engineer/

function open(page: Page, id = STORY_ID) {
  return page.goto(`/iframe.html?id=${id}&viewMode=story&globals=${GLOBALS}`, {
    waitUntil: "load",
  })
}

test.describe("personality settings", () => {
  test("edits the personality and returns to the built-in text", async ({ page }) => {
    await open(page)
    await page.getByRole("button", { name: "Edit", exact: true }).click()
    await expect(page.getByText("This text also holds working rules")).toBeVisible()

    const field = page.getByRole("textbox", { name: "Personality" })
    const reset = page.getByRole("button", { name: "Reset to built-in" })
    const saved = page.getByTestId("personality-save")

    await expect(field).toHaveValue(BUILTIN)
    await expect(reset).toBeDisabled()

    await field.fill("Custom soul")
    await expect(saved).toHaveText('{"soul":"Custom soul"}')
    await expect(reset).toBeEnabled()

    await reset.click()
    await page.getByRole("dialog").getByRole("button", { name: "Replace", exact: true }).click()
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

  test("saves, picks, updates and deletes a preset", async ({ page }) => {
    await open(page)
    await page.getByRole("button", { name: "Edit", exact: true }).click()

    const field = page.getByRole("textbox", { name: "Personality" })
    const title = page.getByRole("textbox", { name: "Preset name" })
    const menu = page.locator('[data-slot="select-select-trigger"]')
    const store = page.getByRole("button", { name: "Save as preset" })
    const saved = page.getByTestId("personality-save")
    const dialog = page.getByRole("dialog")
    const pick = async (name: string) => {
      await menu.click()
      await page.getByRole("option", { name, exact: true }).click()
    }

    await expect(menu).toHaveText("Built-in")
    await title.fill("Friendly")
    await expect(store).toBeDisabled()

    await field.fill("Be kind")
    await expect(menu).toHaveText("Custom")
    await store.click()
    await expect(menu).toHaveText("Friendly")
    await expect(saved).toHaveText('{"soul":"Be kind","soul_presets":{"Friendly":"Be kind"}}')

    await pick("Built-in")
    await expect(field).toHaveValue(BUILTIN)
    await expect(saved).toHaveText('{"soul_presets":{"Friendly":"Be kind"}}')
    await pick("Friendly")
    await expect(field).toHaveValue("Be kind")

    await field.fill("Be very kind")
    await expect(menu).toHaveText("Custom")
    await pick("Friendly")
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(field).toHaveValue("Be very kind")
    await expect(menu).toHaveText("Custom")

    await expect(title).toHaveValue("Friendly")
    await page.getByRole("button", { name: "Replace preset" }).click()
    await expect(menu).toHaveText("Friendly")
    await expect(saved).toHaveText('{"soul":"Be very kind","soul_presets":{"Friendly":"Be very kind"}}')

    await page.getByRole("button", { name: "Delete preset" }).click()
    await expect(field).toHaveValue("Be very kind")
    await expect(menu).toHaveText("Custom")
    await expect(saved).toHaveText('{"soul":"Be very kind","soul_presets":{}}')
  })

  test("forgets the name of an edited preset after a discard", async ({ page }) => {
    await open(page, `${STORY_ID}-discard`)
    await page.getByRole("button", { name: "Edit", exact: true }).click()
    await page.evaluate(() =>
      window.postMessage(
        {
          type: "configLoaded",
          config: {},
          globalConfig: { soul_presets: { Frog: "Ribbit" } },
          features: { indexing: false, sandboxControls: false, backgroundSubagents: false, speechToText: false },
        },
        "*",
      ),
    )

    const field = page.getByRole("textbox", { name: "Personality" })
    const title = page.getByRole("textbox", { name: "Preset name" })
    await page.locator('[data-slot="select-select-trigger"]').click()
    await page.getByRole("option", { name: "Frog", exact: true }).click()
    await expect(field).toHaveValue("Ribbit")
    await field.fill("Ribbit!")
    await expect(title).toHaveValue("Frog")

    await page.getByRole("button", { name: "Discard", exact: true }).click()
    await expect(field).toHaveValue(BUILTIN)
    await field.fill("Something else")
    await expect(title).toHaveValue("")
    await expect(page.getByRole("button", { name: "Save as preset" })).toBeDisabled()
  })
})
