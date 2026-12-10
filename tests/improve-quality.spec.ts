import { test, expect } from "@playwright/test";
import { resetImageToolsPersistence } from "./playwright_helpers";

// The Improve Quality tool's How Much to Do menu: each option shows its
// tooltip, taken from the registry's optionDetails through toolStrings.
const HARNESS_ROUTE = "/?mode=bloom-harness";

const card = (page: import("@playwright/test").Page) =>
  page.locator('[data-tool-id="improve_quality"]');

test.describe("improve quality tool", () => {
  test.beforeEach(async ({ page }) => {
    await resetImageToolsPersistence(page, HARNESS_ROUTE);
    await page.goto(HARNESS_ROUTE);
    await expect(page.getByTestId("thumbnail-strip-bookImages")).toBeVisible();
  });

  test("shows each How Much to Do option's tooltip in the menu", async ({ page }) => {
    test.setTimeout(30_000);
    await page.getByRole("button", { name: /Enhance/i }).click();
    await page.getByText("Improve Quality", { exact: true }).click();

    const amount = card(page)
      .locator('div:has(> input[data-testid="input-changeAmount"])')
      .getByRole("combobox");
    await expect(amount).toHaveText("Sharpen and clean up");

    await amount.click();
    // Each option's accessible name is its label; the tooltip only describes it.
    await expect(page.getByRole("option", { name: "Recreate", exact: true })).toBeVisible();
    await page.getByRole("option", { name: "Recreate" }).hover();
    await expect(
      page.getByRole("tooltip").filter({ hasText: "Makes the picture again" }),
    ).toBeVisible();

    await page.getByRole("option", { name: "Just sharpen" }).hover();
    // The previous tooltip may still be fading out, so find this one by its text.
    await expect(
      page.getByRole("tooltip").filter({ hasText: "changes nothing else" }),
    ).toBeVisible();
  });
  test("shows an option's tooltip when the arrow keys move to it", async ({ page }) => {
    test.setTimeout(30_000);
    await page.getByRole("button", { name: /Enhance/i }).click();
    await page.getByText("Improve Quality", { exact: true }).click();

    const amount = card(page)
      .locator('div:has(> input[data-testid="input-changeAmount"])')
      .getByRole("combobox");
    await amount.click();
    // The menu opens with focus on the chosen option, Sharpen and clean up;
    // one step down is Recreate.
    await expect(page.getByRole("option", { name: "Sharpen and clean up" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option", { name: "Recreate", exact: true })).toBeFocused();
    await expect(
      page.getByRole("tooltip").filter({ hasText: "Makes the picture again" }),
    ).toBeVisible();
    // The closed field shows only the chosen option's label.
    await page.keyboard.press("Enter");
    await expect(amount).toHaveText("Recreate");
  });
});
