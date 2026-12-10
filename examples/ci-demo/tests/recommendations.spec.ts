import { test, expect } from "@lookhere/playwright";

test("shows recommendations", async ({ page }) => {
  await page.goto("/?list=new");
  await expect(page.locator("#recs")).toHaveText("Desk lamp, Mug", { timeout: 2000 });
});
