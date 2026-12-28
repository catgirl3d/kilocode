import { expect, test, type Page } from "@playwright/test"
import { open } from "./helpers/prompt-input"

// Answers the Git requests like the extension host, each after its own delay in milliseconds.
async function host(page: Page, delay: { base: number; diff: number }) {
  await page.addInitScript((delay) => {
    Object.defineProperty(window, "acquireVsCodeApi", {
      value: () => ({
        getState: () => undefined,
        setState: () => undefined,
        postMessage: (message: { type: string; requestId?: string }) => {
          if (message.type === "requestGitDiffBase") {
            setTimeout(() => {
              window.postMessage(
                { type: "gitDiffBaseResult", requestId: message.requestId, base: "main" },
                window.origin,
              )
            }, delay.base)
          }
          if (message.type === "requestGitDiff") {
            setTimeout(() => {
              window.postMessage(
                { type: "gitDiffResult", requestId: message.requestId, path: "staged_diff_output.txt" },
                window.origin,
              )
            }, delay.diff)
          }
        },
      }),
    })
  }, delay)
}

async function openRepo(page: Page) {
  const input = await open(page)
  await page.evaluate(() => window.postMessage({ type: "gitStatus", repo: true }, window.origin))
  return input
}

function menuButton(page: Page) {
  return page.getByRole("button", { name: "Attach Git diff", exact: true })
}

async function attachStaged(page: Page, delay: number) {
  await host(page, { base: 0, diff: delay })
  const input = await openRepo(page)
  await menuButton(page).click()
  await page.getByRole("menuitem", { name: /^Staged changes/ }).click()
  await expect(input).toHaveValue(/@staged_diff_output\.txt/)
  await expect(page.getByRole("menuitem")).toHaveCount(0)
  // The menu's close handler runs a moment after the content unmounts.
  await page.waitForTimeout(100)
  await page.keyboard.type("hi")
  await expect(input).toHaveValue(/hi$/)
}

test("typing continues in the prompt after a fast attach", async ({ page }) => {
  await attachStaged(page, 40)
})

test("typing continues in the prompt after an attach that answers in 400 ms", async ({ page }) => {
  await attachStaged(page, 400)
})

test("arrow keys keep working when the base branch arrives", async ({ page }) => {
  await host(page, { base: 600, diff: 0 })
  await openRepo(page)
  await menuButton(page).focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menuitem", { name: /^Staged changes/ })).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("menuitem", { name: /^Unstaged changes/ })).toBeFocused()

  await expect(page.getByRole("menuitem", { name: /^Branch changes vs main/ })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /^Unstaged changes/ })).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("menuitem", { name: /^All local changes/ })).toBeFocused()
})
