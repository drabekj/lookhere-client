import { test, expect } from "@lookhere/playwright";

test("adds the desk lamp to the cart", async ({ page }) => {
  await page.goto("/");
  await test.step("Add the desk lamp", async () => {
    await page.getByRole("button", { name: "Add to cart" }).first().click();
  });
  await expect(page.getByTestId("cart-count")).toHaveText("1", { timeout: 3000 });
});

test("adds a notebook to the cart", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Add to cart" }).nth(1).click();
  await expect(page.getByTestId("cart-count")).toHaveText("1");
});
