import { expect, test } from "@playwright/test";

// Smoke flow: dev sign-in, Home, a placeholder page, the command palette, dark mode, sign out.
// Needs the dev server on :4100 with MAGNET_DEV_LOGIN=on and the local database (docker compose up -d && npm run setup).
test("sign in, look around, sign out", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/auth/);
  await expect(page.getByText("Development sign-in").first()).toBeVisible();
  await expect(page.locator("form[data-ready=true]")).toBeVisible(); // React has hydrated

  await page.getByRole("button", { name: /Sign in for development/ }).click();
  await expect(
    page.getByRole("heading", { name: /Good (morning|afternoon|evening), Asha/ }),
  ).toBeVisible();
  await expect(page.getByText("What needs me today")).toBeVisible();
  await expect(page.getByText("Applications to review")).toBeVisible();

  await page.getByRole("link", { name: "Jobs" }).first().click();
  await expect(page.getByRole("heading", { name: "Jobs", level: 1 })).toBeVisible();

  await page.keyboard.press("Control+k");
  await expect(page.getByPlaceholder(/Jump to a page/)).toBeVisible();
  await page.keyboard.type("settings");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();

  await page.getByRole("button", { name: "Switch light or dark mode" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.getByRole("button", { name: "Your account" }).click();
  await page.getByRole("menuitem", { name: /Sign out/ }).click();
  await expect(page).toHaveURL(/\/auth/);
});

test("health route", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.ok()).toBe(true);
  expect(await res.json()).toMatchObject({ status: "ok", db: "ok" });
});
